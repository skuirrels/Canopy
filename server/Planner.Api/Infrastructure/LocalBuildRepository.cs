using Planner.Api.Application;
using Planner.Api.Domain;

namespace Planner.Api.Infrastructure;

public sealed class LocalBuildRepository(LocalAgentEnvironment git, LocalVerificationEnvironment verification) : IBuildRepository
{
    private const int MaximumFiles = 300;

    // Only unverified runs show the mutable working copy. Review uses the two recorded commit IDs.
    public async Task<BuildChanges?> Changes(FactoryRun run, string? tested, CancellationToken ct)
    {
        if (run.WorkspacePath is not { } workspace || !Directory.Exists(workspace)) return null;
        var files = new List<BuildFile>();
        var args = new List<string> { "diff", "--numstat", "--no-ext-diff", "--no-textconv", "--no-renames", run.Snapshot.Environment.BaseCommit };
        if (tested is not null) args.Add(tested);
        args.Add("--");
        foreach (var line in (await verification.ReadGit(workspace, [.. args], ct)).Split('\n', StringSplitOptions.RemoveEmptyEntries))
        {
            var parts = line.Split('\t', 3);
            if (parts.Length == 3) files.Add(new(parts[2], int.TryParse(parts[0], out var added) ? added : null, int.TryParse(parts[1], out var removed) ? removed : null, false));
        }
        if (tested is not null)
        {
            var baseline = run.Snapshot.Environment.BaseCommit;
            string? patch = null;
            try { patch = await verification.CommittedPatch(workspace, baseline, tested, ct); }
            catch (RuleException) { /* Never present a partial patch as the change being accepted. */ }
            return new(files.Take(MaximumFiles).ToList(), files.Count > MaximumFiles, baseline, patch);
        }
        foreach (var path in (await git.Git(workspace, ["ls-files", "--others", "--exclude-standard", "-z"], ct)).Split('\0', StringSplitOptions.RemoveEmptyEntries))
            files.Add(new(path.Trim(), Lines(Path.Combine(workspace, path.Trim())), null, true));
        return new(files.Take(MaximumFiles).ToList(), files.Count > MaximumFiles);
    }

    public async Task<string> Candidate(FactoryRun run, CancellationToken ct)
    {
        if (run.WorkspacePath is not { } workspace || !Directory.Exists(workspace)) throw new RuleException("This build's working copy no longer exists. Start a new build.", 409);
        return (await git.Git(workspace, ["rev-parse", "HEAD"], ct)).Trim();
    }

    // Prepare an unreachable object only. No branch or checkout moves until the intent is durable.
    public async Task<string> Plan(FactoryRun run, string candidate, Guid requestId, CancellationToken ct)
    {
        var env = run.Snapshot.Environment;
        var workspace = run.WorkspacePath ?? throw new RuleException("Missing build worktree.", 409);
        if (await Candidate(run, ct) != candidate || !string.IsNullOrWhiteSpace(await git.Git(workspace, ["status", "--porcelain", "--untracked-files=all"], ct)))
            throw new RuleException("The tested worktree changed. Build again.", 409);
        if (candidate == env.BaseCommit || await Tip(env, ct) != env.BaseCommit)
            throw new RuleException("The target moved or there are no new changes. Build from the latest branch.", 409);
        var tree = (await git.Git(workspace, ["rev-parse", $"{candidate}^{{tree}}"], ct)).Trim();
        var message = $"Merge Canopy build: {run.Snapshot.Title}\n\nCanopy-Keep: {requestId}";
        return (await git.Git(env.RepositoryPath, ["commit-tree", tree, "-p", env.BaseCommit, "-p", candidate, "-m", message], ct)).Trim();
    }

    private async Task<string> Tip(FactoryEnvironmentSnapshot env, CancellationToken ct) =>
        (await git.Git(env.RepositoryPath, ["rev-parse", "--verify", "--end-of-options", $"refs/heads/{env.BaseRef}^{{commit}}"], ct)).Trim();

    public async Task<bool> Contains(FactoryRun run, string commit, CancellationToken ct)
    {
        var env = run.Snapshot.Environment;
        var tip = await Tip(env, ct);
        return (await git.Git(env.RepositoryPath, ["merge-base", commit, tip], ct, acceptDiff: true)).Trim() == commit;
    }

    public async Task Apply(FactoryRun run, PendingKeep intent, CancellationToken ct)
    {
        var env = run.Snapshot.Environment;
        var repository = env.RepositoryPath;
        var branch = env.BaseRef;
        var checkedOut = CheckedOut(await git.Git(repository, ["worktree", "list", "--porcelain"], ct), branch);
        if (await Tip(env, ct) != env.BaseCommit) throw new RuleException("Target branch changed. Build again.", 409);
        if (checkedOut is null)
            await git.Git(repository, ["update-ref", $"refs/heads/{branch}", intent.Commit, env.BaseCommit], ct);
        else
        {
            if ((await git.Git(checkedOut, ["status", "--porcelain", "--untracked-files=no"], ct)).Trim().Length > 0)
                throw new RuleException($"{branch} has uncommitted changes. Commit or stash them first.", 409);
            if ((await git.Git(checkedOut, ["symbolic-ref", "HEAD"], ct)).Trim() != $"refs/heads/{branch}")
                throw new RuleException("The checked-out branch changed.", 409);
            await git.Git(checkedOut, ["merge", "--ff-only", intent.Commit], ct);
        }
    }

    private static string? CheckedOut(string worktrees, string branch)
    {
        string? path = null;
        foreach (var line in worktrees.Split('\n'))
        {
            if (line.StartsWith("worktree ")) path = line[9..].Trim();
            else if (line.Trim() == $"branch refs/heads/{branch}") return path;
        }
        return null;
    }
    private static int? Lines(string path)
    {
        try { var info = new FileInfo(path); return info.Exists && info.Length <= 1_000_000 ? File.ReadLines(path).Count() : null; }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }
}
