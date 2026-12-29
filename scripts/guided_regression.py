"""Guided build checks using the execution suite's isolated CLI, repository and DuckDB."""
import concurrent.futures
import copy
import http.client
import urllib.error
import subprocess
import time
import uuid
from pathlib import Path


def exercise(repo, call, check, configure, definition, pid, tid, revision, connection,
             restart, fake, scratch, env, process):
    def git(*args, cwd=repo):
        return subprocess.check_output(['git', *args], cwd=cwd, text=True).strip()

    def path(build):
        return '/api/factory/builds/' + build['runId']

    def body(build, **kwargs):
        return dict(requestId=str(uuid.uuid4()), expectedRevision=build['revision'], **kwargs)

    def wait(build, phase='yourTurn'):
        until = time.monotonic() + 45
        while time.monotonic() < until:
            result = call(path(build))
            if result['phase'] == phase:
                return result
            assert result['phase'] not in ('failed', 'stopped'), result
            time.sleep(.2)
        raise AssertionError(result)

    def build():
        return call(f'/api/factory/tasks/{tid}/build', 'POST',
                    dict(expectedRevision=revision(), requestId=str(uuid.uuid4())), 201)

    def workspace(result):
        return Path(call('/api/factory/runs/' + result['runId'])['run']['workspacePath'])

    branch = git('branch', '--show-current')
    call(f'/api/agents/projects/{pid}/connection', 'PUT',
         connection | dict(baseRef=branch, expectedRevision=revision()))
    failing = copy.deepcopy(definition)
    failing['stages'][2]['steps'][0]['command']['arguments'] = ['-c', 'raise SystemExit(1)']
    configure(failing, 'Failing guided checks')
    failed = wait(build(), 'failed')
    check(failed['failedWhile'] == 'testing', 'a real nonzero check stops the guided build')
    call(path(failed)+'/keep', 'POST', body(failed), 409)
    configure(definition, 'Passing guided checks')
    first = wait(build())
    work = workspace(first)
    check(first['testedCommit'] == git('rev-parse', 'HEAD', cwd=work), 'summary identifies tested commit')
    original = git('rev-parse', 'HEAD')
    check(first['changes']['patch'].strip() == git('diff','--no-renames',original,first['testedCommit'],cwd=work),
          'review shows exactly the committed diff')
    missing = work.with_name(work.name+'-away')
    work.rename(missing)
    try:
        call(path(first)+'/keep', 'POST', body(first), 409)
    finally:
        missing.rename(work)
    tracked = work/'implemented.txt'
    content = tracked.read_bytes()
    tracked.write_bytes(content+b'changed')
    call(path(first)+'/keep', 'POST', body(first), 409)
    tracked.write_bytes(content)
    check(git('rev-parse','HEAD') == original, 'missing worktree and changed tracked content cannot be kept')
    (work/'extra.txt').write_text('unverified')
    call(path(first)+'/keep', 'POST', body(first), 409)
    check(call(path(first))['changes'] == first['changes'], 'untracked files excluded from tested change')
    git('add', 'extra.txt', cwd=work)
    git('commit', '-qm', 'worktree changed', cwd=work)
    call(path(first)+'/keep', 'POST', body(first), 409)
    check(git('rev-parse','HEAD') == original, 'dirty or moved HEAD cannot be kept')
    git('checkout', '--detach', first['testedCommit'], cwd=work)
    fake.write_text(fake.read_text().replace("if write: pathlib.Path('implemented.txt')",
        "if write and 'This is a revision.' in prompt: pathlib.Path('revision.txt').write_text('requested')\nif write: pathlib.Path('implemented.txt')"))
    second = wait(call(path(first)+'/changes','POST',body(first,note='Revise the fixture')))
    check(second['previousRunId']==first['runId'] and (workspace(second)/'revision.txt').exists(), 'request changes creates a revision')
    git('commit','--allow-empty','-qm','branch advanced')
    call(path(second)+'/keep','POST',body(second),409)
    current = wait(call(path(second)+'/again','POST',body(second)))
    # Pause Git after the branch moved but before the HTTP handler can persist the decision.
    wrapper = scratch/'test-git'
    marker = scratch/'landed'
    wrapper.write_text("""#!/bin/sh
git "$@" || exit $?
if [ "$1" = merge ]; then
  touch "$TEST_LANDED"
  sleep 20
fi
""")
    wrapper.chmod(0o755)
    env.update(Agents__GitExecutable=str(wrapper), TEST_LANDED=str(marker))
    restart()
    check(call(path(current))['phase']=='yourTurn','waiting build survives restart after rebuilding on moved branch')
    statuses = call('/api/workspace')['statuses']
    def complete(status, value):
        call('/api/statuses/'+status['id'], 'PATCH', dict(expectedRevision=revision(),
             name=status['name'],color=status['color'],isCompleted=value))
    done = next(s for s in statuses if s['isCompleted'])
    complete(done,False)
    call(path(current)+'/keep','POST',body(current),409)
    complete(done,True)
    another = next(s for s in statuses if not s['isCompleted'] and s['id']!=call('/api/workspace')['items'][0]['statusId'])
    complete(another,True)
    call(path(current)+'/keep','POST',body(current),409)
    check(not marker.exists(), 'no destination and ambiguous destinations cannot change Git')
    keep = body(current, completedStatusId=another['id'])
    with concurrent.futures.ThreadPoolExecutor() as pool:
        request = pool.submit(call, path(current)+'/keep','POST',keep)
        deadline = time.monotonic()+20
        while not marker.exists():
            if request.done(): raise AssertionError(request.result())
            assert time.monotonic()<deadline
            time.sleep(.05)
        landed = git('rev-parse','HEAD')
        competing = call(path(current))
        call(path(current)+'/changes','POST',body(competing,note='competing action'),409)
        process().kill()
        process().wait(timeout=20)
        try:
            request.result()
            raise AssertionError('Expected interrupted request')
        except (http.client.RemoteDisconnected, ConnectionError, urllib.error.URLError):
            pass
    git('commit','--allow-empty','-qm','later unrelated branch change')
    advanced=git('rev-parse','HEAD')
    restart()
    saved = call(path(current))
    check(saved['keptCommit']==landed and saved['taskDone'] and
          git('rev-parse',landed+'^{tree}')==git('rev-parse', current['testedCommit']+'^{tree}') and
          call('/api/workspace')['items'][0]['statusId']==another['id'],
          'crash recovery records the exact tested merge and selected destination after branch drift')
    check(call(path(current)+'/keep','POST',keep)['keptCommit']==landed and git('rev-parse','HEAD')==advanced,
          'Keep retry has the original receipt and never merges twice')
    call(path(current)+'/changes','POST',body(saved,note='too late'),409)
    call(path(current)+'/again','POST',body(saved),409)
    check(git('rev-parse','HEAD')==advanced,'kept work rejects new conflicting decisions')
    deadline=time.monotonic()+10
    while call(path(current))['state']=='running':
        assert time.monotonic()<deadline
        time.sleep(.2)
    call(f'/api/projects/{pid}?expectedRevision={revision()}', 'DELETE')
