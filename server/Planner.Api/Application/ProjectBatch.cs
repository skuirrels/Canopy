using Planner.Api.Domain;
using System.Text.Json.Serialization;

namespace Planner.Api.Application;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ProjectBatch(List<BatchGroup> Groups);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BatchGroup(CreateProject? NewProject, Guid? ProjectId, long? ExpectedRevision, List<BatchTask> Tasks);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BatchTask(string Key, string Title, string? ParentKey, Guid? ParentId, Guid? StatusId);
public sealed record CreatedGroup(Guid ProjectId, long Revision, Dictionary<string, Guid> TaskIds);

public sealed partial class PlannerService
{
    public async Task<List<CreatedGroup>> CreateBatch(ProjectBatch input, CancellationToken ct)
    {
        if (input.Groups is not { Count: > 0 and <= 50 }) throw new RuleException("Supply 1 to 50 project groups.");
        var created = new List<CreatedGroup>();
        await store.WriteAsync(data =>
        {
            var seen = new HashSet<Guid>();
            var remaining = 500;
            foreach (var group in input.Groups)
            {
                if (group?.Tasks is null || (remaining -= group.Tasks.Count) < 0)
                    throw new RuleException("Supply task arrays with at most 500 tasks in total.");
                ProjectGraph graph;
                if (group.NewProject is { } draft && group.ProjectId is null && group.ExpectedRevision is null)
                {
                    if (data.Projects.Any(p => string.Equals(p.Name, draft.Name?.Trim(), StringComparison.OrdinalIgnoreCase)))
                        throw new RuleException("A project with this name already exists. Clarify which project to use.");
                    graph = data.Graph(CreateProjectIn(data, draft).Id);
                }
                else if (group.NewProject is null && group.ProjectId is Guid id && group.ExpectedRevision is long revision && group.Tasks.Count > 0)
                    graph = data.Graph(id, revision);
                else throw new RuleException("Provide either newProject or a project ID, revision and tasks.");

                if (!seen.Add(graph.Project.Id)) throw new RuleException("Group all tasks for a project together.");
                var ids = new Dictionary<string, Guid>(StringComparer.Ordinal);
                foreach (var task in group.Tasks)
                {
                    if (task is null || string.IsNullOrWhiteSpace(task.Key) || task.Key.Length > 100 || ids.ContainsKey(task.Key))
                        throw new RuleException("Provide a unique, nonempty task key of at most 100 characters per group.");
                    var parent = task.ParentId;
                    if (task.ParentKey is not null)
                    {
                        if (parent.HasValue || !ids.TryGetValue(task.ParentKey, out var parentId))
                            throw new RuleException("Use a single parent ID or an earlier parent key in the same group.");
                        parent = parentId;
                    }
                    var item = graph.Add(task.Title, parent, task.StatusId);
                    data.Items.Add(item);
                    ids.Add(task.Key, item.Id);
                }
                if (ids.Count > 0) graph.Project.Touch();
                created.Add(new(graph.Project.Id, graph.Project.Revision, ids));
            }
        }, ct);
        return created;
    }
}
