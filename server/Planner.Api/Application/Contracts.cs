using Planner.Api.Domain;
using System.Text.Json.Serialization;
namespace Planner.Api.Application;

public sealed record CreateProject(string Name, string Description, string Color);
public sealed record EditProject(long ExpectedRevision, string Name, string Description, string Color);
public sealed record CreateItem(long ExpectedRevision, string Title, Guid? ParentId, Guid? StatusId, string? ComponentTitle = null);
public sealed record EditItem(long ExpectedRevision, string Title, string SpecJson, Guid StatusId, string Priority, Guid? AssigneeId, DateOnly? StartDate, DateOnly? DueDate, List<Guid> DependencyIds, List<Guid>? AssigneeIds = null)
{
    private double? estimatedHours;
    [JsonIgnore] public bool HasEstimatedHours { get; private set; }
    // Track explicit null separately from omission, so older clients preserve estimates.
    public double? EstimatedHours { get => estimatedHours; init { estimatedHours = value; HasEstimatedHours = true; } }
}
public sealed record MoveItem(long ExpectedRevision, Guid? ParentId, Guid StatusId, Guid? BeforeId);
public sealed record LayoutPosition(Guid Id, double X, double Y);
public sealed record SaveLayout(long ExpectedRevision, List<LayoutPosition> Positions);
public sealed record OrderStatuses(long ExpectedRevision, List<Guid> StatusIds);
public sealed record OrderSiblings(long ExpectedRevision, Guid? ParentId, List<Guid> ItemIds);
public sealed record CreateStatus(long ExpectedRevision, string Name, string Color);
public sealed record EditStatus(long ExpectedRevision, string Name, string Color, bool IsCompleted);
public sealed record CreateComponentNote(long ExpectedRevision, string? Title, DateOnly? HeldOn, string? Markdown);
public sealed record EditComponentNote(long ExpectedRevision, string? Title, DateOnly? HeldOn, string? Markdown);
public sealed record CreatePerson(string Name);
public sealed record EditPerson(string Name);
public sealed record WorkflowDefault(string Name, string Color, bool IsCompleted);
public sealed class WorkspaceData
{
    public List<PlanImportEntry> PlanImports { get; init; } = [];
    [JsonIgnore] public List<FactoryProjectSetup> FactoryProjectSetups { get; init; } = [];
    [JsonIgnore] public List<CalibrationTriggerReceipt> CalibrationTriggers { get; init; } = [];
    [JsonIgnore] public List<ProjectCalibrationPolicy> CalibrationPolicies { get; init; } = [];
    [JsonIgnore] public List<FactoryCalibration> Calibrations { get; init; } = [];
    public bool CalibrationBusy(Guid itemId) => Calibrations.Any(x => x.ItemId == itemId && (x.Active || x.State == "needsAttention"));
    [JsonIgnore] public List<FactoryDeployment> Deployments { get; init; } = [];
    [JsonIgnore] public List<FactoryDeploymentOperation> DeploymentOperations { get; init; } = [];
    [JsonIgnore] public List<FactoryParallelRun> ParallelRuns { get; init; } = [];
    [JsonIgnore] public List<FactoryParallelStage> ParallelStages { get; init; } = [];
    [JsonIgnore] public List<FactoryAnalyticsReceipt> AnalyticsReceipts { get; init; } = [];
    [JsonIgnore] public List<FactoryAnalyticsReportIdentity> AnalyticsReportIdentities { get; init; } = [];
    [JsonIgnore] public List<FactoryErrorEventIdentity> ErrorEventIdentities { get; init; } = [];
    [JsonIgnore] public List<FactoryErrorFeedReceipt> ErrorFeedReceipts { get; init; } = [];
    [JsonIgnore] public List<FactoryIntakeSource> IntakeSources { get; init; } = [];
    [JsonIgnore] public List<FactoryIntakeCollection> IntakeCollections { get; init; } = [];
    [JsonIgnore] public List<FactoryIntakeCandidate> IntakeCandidates { get; init; } = [];
    [JsonIgnore] public List<IntakeObservation> IntakeObservations { get; init; } = [];
    [JsonIgnore] public List<IntakeDecision> IntakeDecisions { get; init; } = [];
    [JsonIgnore] public List<ProjectDeliveryPolicy> DeliveryPolicies { get; init; } = [];
    [JsonIgnore] public List<FactoryDelivery> Deliveries { get; init; } = [];
    [JsonIgnore] public List<FactoryDeliveryOperation> DeliveryOperations { get; init; } = [];
    [JsonIgnore] public List<ProjectRepairPolicy> RepairPolicies { get; init; } = [];
    [JsonIgnore] public List<FactoryRepairLoop> RepairLoops { get; init; } = [];
    [JsonIgnore] public List<FactoryRepairAttempt> RepairAttempts { get; init; } = [];
    [JsonIgnore] public List<FactoryReviewRound> ReviewRounds { get; init; } = [];
    [JsonIgnore] public List<FactoryReviewFinding> ReviewFindings { get; init; } = [];
    [JsonIgnore] public List<TaskAcceptanceCriteria> AcceptanceCriteria { get; init; } = [];
    [JsonIgnore] public List<FactoryVerificationReceipt> VerificationReceipts { get; init; } = [];
    [JsonIgnore] public List<FactoryCriterionVerdict> CriterionVerdicts { get; init; } = [];
    [JsonIgnore] public List<FactoryArtifact> FactoryArtifacts { get; init; } = [];
    [JsonIgnore] public List<ProjectFactoryExecutionPolicy> ExecutionPolicies { get; init; } = [];
    [JsonIgnore] public List<FactoryRun> FactoryRuns { get; init; } = [];
    [JsonIgnore] public List<FactoryStageRun> FactoryStageRuns { get; init; } = [];
    [JsonIgnore] public List<FactoryStepRun> FactoryStepRuns { get; init; } = [];
    [JsonIgnore] public List<FactoryPipeline> FactoryPipelines { get; init; } = [];
    [JsonIgnore] public List<PipelineVersion> PipelineVersions { get; init; } = [];
    [JsonIgnore] public List<TaskFactoryConfiguration> TaskFactoryConfigurations { get; init; } = [];
    public List<SpecFileLink> SpecFiles { get; init; } = [];
    public List<ComponentNote> Notes { get; init; } = [];
    [JsonIgnore] public List<ProjectAgentConnection> AgentConnections { get; init; } = [];
    [JsonIgnore] public List<AgentRun> AgentRuns { get; init; } = [];
    public List<Project> Projects { get; init; } = [];
    public List<WorkItem> Items { get; init; } = [];
    public List<WorkflowStatus> Statuses { get; init; } = [];
    public List<Dependency> Dependencies { get; init; } = [];
    public List<Person> People { get; init; } = [];
    public void RemoveFactoryRuns(IEnumerable<Guid> runIds)
    {
        var ids = runIds.ToHashSet();
        var calibrationIds = Calibrations.Where(x => ids.Contains(x.RunId)).Select(x => x.Id).ToHashSet();
        AgentRuns.RemoveAll(x => x.CalibrationJobId.HasValue && calibrationIds.Contains(x.CalibrationJobId.Value));
        Calibrations.RemoveAll(x => ids.Contains(x.RunId));
        var calibrationDeliveries = Deliveries.Where(x => ids.Contains(x.RunId)).Select(x => x.Id).ToHashSet();
        CalibrationTriggers.RemoveAll(x => calibrationDeliveries.Contains(x.DeliveryId));
        ParallelStages.RemoveAll(x => ids.Contains(x.RunId)); ParallelRuns.RemoveAll(x => ids.Contains(x.Id));
        var deliveryIds = Deliveries.Where(x => ids.Contains(x.RunId)).Select(x => x.Id).ToHashSet();
        var deploymentIds = Deployments.Where(x => deliveryIds.Contains(x.DeliveryId)).Select(x => x.Id).ToHashSet();
        DeploymentOperations.RemoveAll(x => deploymentIds.Contains(x.DeploymentId)); Deployments.RemoveAll(x => deploymentIds.Contains(x.Id));
        DeliveryOperations.RemoveAll(x => deliveryIds.Contains(x.DeliveryId)); Deliveries.RemoveAll(x => deliveryIds.Contains(x.Id));
        var loopIds = RepairLoops.Where(x => ids.Contains(x.RootRunId)).Select(x => x.Id).ToHashSet();
        RepairAttempts.RemoveAll(x => loopIds.Contains(x.LoopId)); RepairLoops.RemoveAll(x => loopIds.Contains(x.Id));
        var roundIds = ReviewRounds.Where(x => ids.Contains(x.RunId)).Select(x => x.Id).ToHashSet();
        ReviewFindings.RemoveAll(x => roundIds.Contains(x.RoundId)); ReviewRounds.RemoveAll(x => roundIds.Contains(x.Id));
        VerificationReceipts.RemoveAll(x => ids.Contains(x.RunId)); CriterionVerdicts.RemoveAll(x => ids.Contains(x.RunId));
        FactoryArtifacts.RemoveAll(x => ids.Contains(x.RunId));
        FactoryStepRuns.RemoveAll(x => ids.Contains(x.RunId)); FactoryStageRuns.RemoveAll(x => ids.Contains(x.RunId)); FactoryRuns.RemoveAll(x => ids.Contains(x.Id));
    }
    public ProjectGraph Graph(Guid projectId, long? revision = null)
    {
        var project = Projects.SingleOrDefault(p => p.Id == projectId) ?? throw new RuleException("Project not found.", 404);
        if (revision.HasValue) Rules.Revision(revision.Value, project.Revision);
        return new(project, Items.Where(x => x.ProjectId == projectId).ToList(), Statuses.Where(x => x.ProjectId == projectId).ToList(), Dependencies.Where(x => x.ProjectId == projectId).ToList());
    }
    public ProjectGraph ForItem(Guid itemId, long revision)
    {
        var item = Items.SingleOrDefault(x => x.Id == itemId) ?? throw new RuleException("Task not found.", 404);
        return Graph(item.ProjectId, revision);
    }
}
public interface IWorkspaceStore
{
    string ChangeTag { get; }
    Task<WorkspaceData> ReadAsync(CancellationToken cancellationToken);
    Task<WorkspaceData> WriteAsync(Action<WorkspaceData> change, CancellationToken cancellationToken);
}
