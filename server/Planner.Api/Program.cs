using DuckDB.EFCoreProvider.Extensions;
using Microsoft.EntityFrameworkCore;
using Planner.Api.Application;
using Planner.Api.Domain;
using Planner.Api.Infrastructure;
using Planner.Api;

if (args.FirstOrDefault() == LocalProcessHost.Argument)
{ Environment.ExitCode = await LocalProcessHost.Run(args); return; }

var builder = WebApplication.CreateBuilder(args);
// Optional machine settings stay out of source control. Preserve environment/CLI precedence.
builder.Configuration.AddJsonFile("appsettings.Local.json", optional: true, reloadOnChange: false).AddEnvironmentVariables().AddCommandLine(args);
builder.Services.AddOpenApi();
var configuredPath = builder.Configuration["Database:Path"] ?? throw new InvalidOperationException("Database:Path is required.");
var databasePath = Path.GetFullPath(configuredPath, builder.Environment.ContentRootPath);
Directory.CreateDirectory(Path.GetDirectoryName(databasePath)!);
builder.Services.AddDbContextFactory<PlannerDb>(options => options.UseDuckDB($"Data Source={databasePath}"));
builder.Services.AddSingleton<IWorkspaceStore, DuckDbWorkspaceStore>();
builder.Services.AddSingleton<IReadOnlyList<WorkflowDefault>>(builder.Configuration.GetSection("WorkflowDefaults").Get<List<WorkflowDefault>>() ?? []);
builder.Services.AddScoped<PlannerService>();
builder.Services.AddScoped<PlanImportService>();
builder.Services.AddSingleton<IMarkdownFiles, LocalMarkdownFiles>();
var skillDiscovery = builder.Configuration.GetSection("Factory:SkillDiscovery").Get<FactorySkillDiscoveryOptions>() ?? throw new InvalidOperationException("Configure Factory:SkillDiscovery.");
skillDiscovery.Validate(); builder.Services.AddSingleton(skillDiscovery);
builder.Services.AddSingleton<IFactorySkillCatalogue, LocalFactorySkillCatalogue>();
builder.Services.AddScoped<FactorySkillService>();
builder.Services.AddScoped<SpecFileService>();
var factoryTemplatePath = builder.Configuration["Factory:TemplatesPath"] ?? throw new InvalidOperationException("Configure Factory:TemplatesPath.");
var factoryTemplates = FactoryTemplateLoader.Load(Path.GetFullPath(factoryTemplatePath, builder.Environment.ContentRootPath));
builder.Services.AddSingleton<IReadOnlyList<FactoryTemplate>>(factoryTemplates);
builder.Services.AddScoped<FactoryService>();
var setupOptions = builder.Configuration.GetSection("Factory:Setup").Get<FactorySetupOptions>() ?? throw new InvalidOperationException("Configure Factory:Setup.");
if (setupOptions.SuggestedSkills is null || setupOptions.SuggestedSkills.Any(x => !FactoryRules.AgentRoles.Contains(x.Key) || x.Value is null || x.Value.Any(s => s is null)) || !factoryTemplates.Any(x => x.Id == setupOptions.DefaultTemplateId) || setupOptions.DefaultCheckTimeoutSeconds < 1 || setupOptions.StarterChecks is null || setupOptions.StarterChecks.Any(x => x is null || string.IsNullOrWhiteSpace(x.Ecosystem) || x.Commands is null || x.Commands.Length == 0 || x.Commands.Any(string.IsNullOrWhiteSpace))) throw new InvalidOperationException("Configure an existing Factory:Setup:DefaultTemplateId, a positive DefaultCheckTimeoutSeconds and non-empty StarterChecks commands.");
builder.Services.AddSingleton(setupOptions);
builder.Services.AddSingleton<IRepositoryChecks, LocalRepositoryChecks>();
builder.Services.AddScoped<FactorySetupService>();
var calibrationOptions = builder.Configuration.GetSection("Factory:Calibration").Get<FactoryCalibrationOptions>() ?? throw new InvalidOperationException("Configure Factory:Calibration.");
calibrationOptions.Validate(); builder.Services.AddSingleton(calibrationOptions);
builder.Services.AddSingleton<ICalibrationWorkspace, LocalCalibrationWorkspace>();
builder.Services.AddSingleton<FactoryCalibrationService>();
builder.Services.AddHostedService<LocalCalibrationRunner>();
var parallelOptions = builder.Configuration.GetSection("Factory:Parallel").Get<FactoryParallelOptions>() ?? throw new InvalidOperationException("Configure Factory:Parallel.");
parallelOptions.Validate(); builder.Services.AddSingleton(parallelOptions);
builder.Services.AddSingleton<IFactoryEnvironment, LocalFactoryEnvironment>();
builder.Services.AddSingleton<IFactoryParallelWorkspace, LocalFactoryParallelWorkspace>();
builder.Services.AddSingleton<LocalFactoryStepExecutor>();
builder.Services.AddScoped<FactoryRunService>();
builder.Services.AddScoped<FactoryBuildService>();
builder.Services.AddSingleton<IBuildRepository, LocalBuildRepository>();
builder.Services.AddSingleton<FactoryExecutionPolicyService>();
builder.Services.AddHostedService<LocalFactoryPolicyMonitor>();
builder.Services.AddSingleton<LocalVerificationEnvironment>();
builder.Services.AddSingleton<IVerificationEnvironment>(services => services.GetRequiredService<LocalVerificationEnvironment>());
builder.Services.AddSingleton<IReviewChanges>(services => services.GetRequiredService<LocalVerificationEnvironment>());
builder.Services.AddSingleton<FactoryQualityService>();
builder.Services.AddSingleton<FactoryReviewService>();
builder.Services.AddSingleton<IRepairWorkspace, LocalRepairWorkspace>();
builder.Services.AddSingleton<FactoryRepairService>();
var deliveryOptions = builder.Configuration.GetSection("Delivery").Get<DeliveryOptions>() ?? throw new InvalidOperationException("Configure Delivery.");
deliveryOptions.Validate(); builder.Services.AddSingleton(deliveryOptions);
builder.Services.AddHttpClient("delivery", client => client.Timeout = Timeout.InfiniteTimeSpan).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddSingleton<GitHubApiClient>();
builder.Services.AddSingleton<IDeliveryProvider, GitHubDeliveryProvider>();
var intakeLimits = builder.Configuration.GetSection("Intake").Get<IntakeLimits>() ?? throw new InvalidOperationException("Configure Intake.");
intakeLimits.Validate(); builder.Services.AddSingleton(intakeLimits);
builder.Services.AddSingleton<IIntakeIssues, GitHubIntakeIssues>();
builder.Services.AddSingleton<IIntakeErrorFeeds, LocalIntakeErrorFeeds>();
builder.Services.AddSingleton<IIntakeAnalyticsFeeds, LocalIntakeAnalyticsFeeds>();
builder.Services.AddSingleton<FactoryIntakeService>();
builder.Services.AddSingleton<IDeliveryWorkspace, LocalDeliveryWorkspace>();
builder.Services.AddSingleton<IDeliveryHooks, LocalDeliveryHooks>();
builder.Services.AddSingleton<FactoryDeliveryService>();
builder.Services.AddSingleton<FactoryDeploymentService>();
builder.Services.AddScoped<FactoryDispatchService>();
builder.Services.AddSingleton<StartupRunRecovery>();
var agentOptions = builder.Configuration.GetSection("Agents").Get<AgentOptions>() ?? throw new InvalidOperationException("Configure Agents.");
agentOptions.WorkspaceRoot = Path.GetFullPath(agentOptions.WorkspaceRoot, builder.Environment.ContentRootPath);
agentOptions.Validate();
builder.Services.AddSingleton(agentOptions);
builder.Services.AddSingleton<LocalAgentEnvironment>();
builder.Services.AddSingleton<IAgentEnvironment>(services => services.GetRequiredService<LocalAgentEnvironment>());
builder.Services.AddSingleton<IFolderPicker, LocalFolderPicker>();
builder.Services.AddScoped<AgentService>();
builder.Services.AddHostedService<LocalAgentRunner>();
builder.Services.AddHostedService<LocalFactoryRunner>();
builder.Services.AddHostedService<LocalParallelFactoryRunner>();
builder.Services.AddHostedService<LocalRepairCoordinator>();
builder.Services.AddHostedService<LocalDeliveryCoordinator>();
var app = builder.Build();
app.Use(async (context, next) =>
{
    try { await next(context); }
    catch (RuleException error) { await Results.Problem(title: error.Message, statusCode: error.Status).ExecuteAsync(context); }
    catch (BadHttpRequestException error) { await Results.Problem(title: "The request is invalid.", detail: error.Message, statusCode: 400).ExecuteAsync(context); }
});
await using (var scope = app.Services.CreateAsyncScope())
{
    var factory = scope.ServiceProvider.GetRequiredService<IDbContextFactory<PlannerDb>>();
    await using var db = await factory.CreateDbContextAsync();
    await PlannerDatabase.Initialize(db, CancellationToken.None);
}
await app.Services.GetRequiredService<StartupRunRecovery>().Recover(CancellationToken.None);
await using (var scope = app.Services.CreateAsyncScope())
    await scope.ServiceProvider.GetRequiredService<FactoryBuildService>().RecoverKeeps();
app.MapOpenApi();
app.MapAgentEndpoints();
app.MapSpecFileEndpoints();
app.MapFactoryEndpoints();
app.UseDefaultFiles(); app.UseStaticFiles();
var instanceId = Guid.NewGuid();
var informationalVersion = System.Reflection.CustomAttributeExtensions.GetCustomAttribute<System.Reflection.AssemblyInformationalVersionAttribute>(typeof(Program).Assembly)?.InformationalVersion;
var revision = informationalVersion?.Split('+').LastOrDefault();
if (revision is null || !System.Text.RegularExpressions.Regex.IsMatch(revision, "^[a-f0-9]{40}$")) revision = null;
app.MapGet("/api/health", () => Results.Ok(new { status = "ready", database = "DuckDB", authentication = "phase-2", instanceId, revision }));
app.MapGet("/api/workspace", async (HttpContext http, IWorkspaceStore store, CancellationToken ct) =>
{
    var tag = store.ChangeTag;
    http.Response.Headers.CacheControl = "no-store";
    if (http.Request.Headers.IfNoneMatch == tag)
    {
        http.Response.Headers.ETag = tag;
        return Results.StatusCode(StatusCodes.Status304NotModified);
    }
    var workspace = await store.ReadAsync(ct);
    // A concurrent commit may have overtaken our snapshot. Never mark it current.
    if (store.ChangeTag == tag) http.Response.Headers.ETag = tag;
    return Results.Ok(workspace);
}).Produces<WorkspaceData>().Produces(304)
  .WithDescription("Returns the workspace or 304 when If-None-Match matches the last observed weak ETag. Use project revisions for writes.");
app.MapPost("/api/projects/batch", (ProjectBatch input, PlannerService service, CancellationToken ct) => service.CreateBatch(input, ct))
    .WithSummary("Create projects and nested tasks atomically")
    .WithDescription("Each group supplies either a new project or an existing project ID and revision. Task keys are unique per group. Parent keys must precede their children. Any error cancels every group.");
app.MapGet("/api/workflow-defaults", ([Microsoft.AspNetCore.Mvc.FromServices] IReadOnlyList<WorkflowDefault> defaults) => defaults)
    .WithSummary("Read the configured workflow for new projects");
app.MapPost("/api/projects", (CreateProject input, PlannerService service, CancellationToken ct) => service.AddProject(input, ct));
app.MapPatch("/api/projects/{id:guid}", (Guid id, EditProject input, PlannerService service, CancellationToken ct) => service.UpdateProject(id, input, ct));
app.MapDelete("/api/projects/{id:guid}", (Guid id, long expectedRevision, PlannerService service, CancellationToken ct) => service.DeleteProject(id, expectedRevision, ct));
app.MapPost("/api/projects/{id:guid}/items", (Guid id, CreateItem input, PlannerService service, CancellationToken ct) => service.AddItem(id, input, ct))
    .WithDescription("Create a task. In an empty project componentTitle creates its first parent in the same transaction. Omit parentId in that case.");
app.MapPost("/api/projects/{id:guid}/plan-imports", (Guid id, ImportPlan input, PlanImportService service, CancellationToken ct) => service.Import(id, input, ct))
    .WithSummary("Import a reviewed plan draft")
    .WithDescription("Atomically creates components, tasks, acceptance criteria and dependencies. Source and item keys identify previous imports, which are preserved. Explicit existingItemId adopts a task in this project without editing it. Unknown references, hierarchy/dependency cycles and stale revisions reject the entire import.")
    .Produces<WorkspaceData>().ProducesProblem(400).ProducesProblem(404).ProducesProblem(409);
app.MapPatch("/api/items/{id:guid}", (Guid id, EditItem input, PlannerService service, CancellationToken ct) => service.UpdateItem(id, input, ct));
app.MapPost("/api/items/{id:guid}/move", (Guid id, MoveItem input, PlannerService service, CancellationToken ct) => service.Move(id, input, ct));
app.MapDelete("/api/items/{id:guid}", (Guid id, long expectedRevision, PlannerService service, CancellationToken ct) => service.DeleteItem(id, expectedRevision, ct));
app.MapPost("/api/items/{id:guid}/notes", (Guid id, CreateComponentNote input, PlannerService service, CancellationToken ct) => service.AddNote(id, input, ct))
    .WithSummary("Add a note to a component")
    .WithDescription("Creates a Markdown note, such as call notes, on a task or component. title is optional (at most 200 characters), heldOn is an optional ISO date and markdown is raw text up to 2 MB. Notes never change the specification, status, dates or hierarchy.")
    .Produces<WorkspaceData>().ProducesProblem(400).ProducesProblem(404).ProducesProblem(409);
app.MapPatch("/api/notes/{id:guid}", (Guid id, EditComponentNote input, PlannerService service, CancellationToken ct) => service.UpdateNote(id, input, ct))
    .WithSummary("Edit a component note")
    .Produces<WorkspaceData>().ProducesProblem(400).ProducesProblem(404).ProducesProblem(409);
app.MapDelete("/api/notes/{id:guid}", (Guid id, long expectedRevision, PlannerService service, CancellationToken ct) => service.DeleteNote(id, expectedRevision, ct))
    .WithSummary("Delete a component note")
    .Produces<WorkspaceData>().ProducesProblem(404).ProducesProblem(409);
app.MapPut("/api/projects/{id:guid}/layout", (Guid id, SaveLayout input, PlannerService service, CancellationToken ct) => service.Layout(id, input, ct));
app.MapPost("/api/projects/{id:guid}/status-order", (Guid id, OrderStatuses input, PlannerService service, CancellationToken ct) => service.ReorderStatuses(id, input, ct));
app.MapPost("/api/projects/{id:guid}/sibling-order", (Guid id, OrderSiblings input, PlannerService service, CancellationToken ct) => service.ReorderSiblings(id, input, ct));
app.MapPost("/api/projects/{id:guid}/statuses", (Guid id, CreateStatus input, PlannerService service, CancellationToken ct) => service.AddStatus(id, input, ct));
app.MapPatch("/api/statuses/{id:guid}", (Guid id, EditStatus input, PlannerService service, CancellationToken ct) => service.UpdateStatus(id, input, ct));
app.MapDelete("/api/statuses/{id:guid}", (Guid id, long expectedRevision, PlannerService service, CancellationToken ct) => service.DeleteStatus(id, expectedRevision, ct));
app.MapDelete("/api/people/{id:guid}", (Guid id, PlannerService service, CancellationToken ct) => service.RemovePerson(id, ct));
app.MapPatch("/api/people/{id:guid}", (Guid id, EditPerson input, PlannerService service, CancellationToken ct) => service.UpdatePerson(id, input, ct))
    .WithSummary("Rename an assignee")
    .WithDescription("Updates the existing assignee name, preserving its ID and all task assignments. Names are trimmed, must contain 1–200 characters and must be unique ignoring case.")
    .ProducesProblem(400).ProducesProblem(404);
app.MapPost("/api/people", (CreatePerson input, PlannerService service, CancellationToken ct) => service.AddPerson(input, ct));
app.MapFallback(async context =>
{
    if (context.Request.Path.StartsWithSegments("/api")) { context.Response.StatusCode = 404; return; }
    var index = Path.Combine(app.Environment.WebRootPath ?? "wwwroot", "index.html");
    if (File.Exists(index)) await context.Response.SendFileAsync(index); else context.Response.StatusCode = 404;
});
app.Run();
public partial class Program;
