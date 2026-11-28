using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.OpenApi.Models;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Shop;

var builder = WebApplication.CreateBuilder(args);

// Chọn nơi lưu dữ liệu: "File" (mặc định, chạy ngay) hoặc "Oracle" (khi Docker/Oracle đã sẵn sàng)
var dataDir = Path.Combine(builder.Environment.ContentRootPath, builder.Configuration["Storage:DataDir"] ?? "data");
var seedDir = Directory.Exists(Path.Combine(builder.Environment.ContentRootPath, "Seed"))
    ? Path.Combine(builder.Environment.ContentRootPath, "Seed")
    : Path.Combine(AppContext.BaseDirectory, "Seed");
var provider = builder.Configuration["Storage:Provider"] ?? "File";
IDataStore store = provider.Equals("Oracle", StringComparison.OrdinalIgnoreCase)
    ? new OracleDataStore(builder.Configuration.GetConnectionString("Oracle")
        ?? throw new InvalidOperationException("Thiếu ConnectionStrings:Oracle trong appsettings."))
    : new JsonFileStore(dataDir);
builder.Services.AddSingleton(store);
builder.Services.AddSingleton<DataWriteLock>();
builder.Services.AddSingleton<OtpSender>();
builder.Services.AddSingleton(sp => new AuthService(dataDir, seedDir, sp.GetRequiredService<OtpSender>(), sp.GetRequiredService<ILogger<AuthService>>()));
builder.Services.AddSingleton<ShopService>();

// Giới hạn số lần gọi API xác thực theo địa chỉ IP (chống dò mật khẩu / spam OTP)
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.OnRejected = async (ctx, ct) => await ctx.HttpContext.Response.WriteAsJsonAsync(new { error = "Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút." }, ct);
    o.AddPolicy("auth", http => RateLimitPartition.GetFixedWindowLimiter(
        http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(1) }));
});

// Swagger: tài liệu + thử API tại /api-docs (bấm "Authorize" và dán token nhận được từ /api/auth/login)
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(c =>
{
    c.SwaggerDoc("v1", new OpenApiInfo
    {
        Title = "PHARMASOFT API",
        Version = "v2",
        Description = "API của hệ thống quản lý nhà thuốc PHARMASOFT.\n\n" +
                      "1. Gọi `POST /api/auth/login` để lấy `token`.\n" +
                      "2. Bấm **Authorize**, nhập token (không cần chữ Bearer).\n" +
                      "3. Mỗi vai trò chỉ đọc/ghi được các collection được phân quyền (xem `GET /api/auth/permissions`).",
    });
    var scheme = new OpenApiSecurityScheme
    {
        Name = "Authorization", Type = SecuritySchemeType.Http, Scheme = "bearer", In = ParameterLocation.Header,
        Description = "Token nhận được từ /api/auth/login",
        Reference = new OpenApiReference { Type = ReferenceType.SecurityScheme, Id = "Bearer" },
    };
    c.AddSecurityDefinition("Bearer", scheme);
    c.AddSecurityRequirement(new OpenApiSecurityRequirement { [scheme] = Array.Empty<string>() });
});

var app = builder.Build();
await store.InitAsync();
await Seeder.RunAsync(store, seedDir, app.Logger);
await app.Services.GetRequiredService<AuthService>().InitAsync(store);
if (store is OracleDataStore oracleStore)
    _ = Task.Run(async () => { try { await oracleStore.ResyncAllAsync(); } catch (Exception ex) { Console.WriteLine("[resync] " + ex.Message); } });

app.UseSwagger(c => c.RouteTemplate = "api-docs/{documentName}/swagger.json");
app.UseSwaggerUI(c =>
{
    c.RoutePrefix = "api-docs";
    c.SwaggerEndpoint("/api-docs/v1/swagger.json", "PHARMASOFT API");
    c.DocumentTitle = "PHARMASOFT API";
});
app.UseRateLimiter();
app.UseDefaultFiles();
app.UseStaticFiles();

var auth = app.Services.GetRequiredService<AuthService>();
var shop = app.Services.GetRequiredService<ShopService>();
var writeLock = app.Services.GetRequiredService<DataWriteLock>();
var nameRule = new Regex("^[a-z0-9][a-z0-9._-]{0,79}$", RegexOptions.Compiled);

static string? BearerToken(HttpRequest req)
{
    var header = req.Headers.Authorization.ToString();
    return header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? header[7..].Trim() : null;
}
static UserAccount Me(HttpContext ctx) => (UserAccount)ctx.Items["user"]!;
static IResult Forbidden(string message) => Results.Json(new { error = message }, statusCode: StatusCodes.Status403Forbidden);

// Bộ lọc: yêu cầu đăng nhập (header Authorization: Bearer <token>)
EndpointFilterDelegate RequireUser(EndpointFilterFactoryContext _, EndpointFilterDelegate next) => async ctx =>
{
    var user = auth.Authenticate(BearerToken(ctx.HttpContext.Request));
    if (user == null) return Results.Json(new { error = "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." }, statusCode: StatusCodes.Status401Unauthorized);
    ctx.HttpContext.Items["user"] = user;
    return await next(ctx);
};

var api = app.MapGroup("/api");

api.MapGet("/health", () => Results.Ok(new { status = "ok", service = "PHARMASOFT", storage = store.Name }))
    .WithTags("Hệ thống").WithSummary("Kiểm tra trạng thái server");

// ───────────────────────── Xác thực ─────────────────────────
var authApi = api.MapGroup("/auth").WithTags("Xác thực").RequireRateLimiting("auth");

authApi.MapPost("/login", async (LoginRequest r) => (await auth.LoginAsync(r.Identifier, r.Password, r.Remember)).ToHttp())
    .WithSummary("Đăng nhập bằng username hoặc email").WithDescription("Sai mật khẩu 5 lần sẽ bị khóa đăng nhập 5 phút. Trả về `token` dùng cho header Authorization.");
authApi.MapPost("/register", async (RegisterRequest r) => (await auth.BeginRegisterAsync(r.Name, r.Email, r.Phone, r.Username, r.Password)).ToHttp())
    .WithSummary("Đăng ký tài khoản khách hàng (bước 1: gửi OTP)").WithDescription("Khi chưa cấu hình SMTP, mã OTP được trả về trong trường `devOtp` (chế độ demo).");
authApi.MapPost("/register/verify", async (OtpVerifyRequest r) => (await auth.CompleteRegisterAsync(r.ChallengeId, r.Code)).ToHttp())
    .WithSummary("Đăng ký tài khoản (bước 2: xác minh OTP)");
authApi.MapPost("/otp/resend", async (ChallengeRequest r) => (await auth.ResendOtpAsync(r.ChallengeId)).ToHttp())
    .WithSummary("Gửi lại mã OTP (sau 60 giây)");
authApi.MapPost("/forgot", async (ForgotRequest r) => (await auth.BeginRecoveryAsync(r.Identifier)).ToHttp())
    .WithSummary("Quên mật khẩu (bước 1: gửi OTP)");
authApi.MapPost("/forgot/verify", (OtpVerifyRequest r) => auth.VerifyRecovery(r.ChallengeId, r.Code).ToHttp())
    .WithSummary("Quên mật khẩu (bước 2: xác minh OTP, nhận resetToken)");
authApi.MapPost("/reset", async (ResetRequest r) => (await auth.ResetPasswordAsync(r.ResetToken, r.Password)).ToHttp())
    .WithSummary("Quên mật khẩu (bước 3: đặt mật khẩu mới)");
authApi.MapGet("/demo-accounts", (IConfiguration cfg) => cfg.GetValue("Auth:ShowDemoAccounts", true) ? Results.Ok(auth.DemoAccounts()) : Results.Ok(Array.Empty<object>()))
    .WithSummary("Tài khoản mẫu còn dùng mật khẩu mặc định (chỉ bật cho bản demo)");

var meApi = authApi.MapGroup("").AddEndpointFilterFactory(RequireUser);
meApi.MapGet("/me", (HttpContext ctx) => Results.Ok(new { user = AuthService.ToPublic(Me(ctx)) }))
    .WithSummary("Thông tin tài khoản đang đăng nhập");
meApi.MapPost("/logout", async (HttpContext ctx) => { await auth.LogoutAsync(BearerToken(ctx.Request)); return Results.Ok(new { ok = true }); })
    .WithSummary("Đăng xuất (hủy token hiện tại)");
meApi.MapPost("/logout-others", async (HttpContext ctx) => (await auth.LogoutOthersAsync(Me(ctx), BearerToken(ctx.Request))).ToHttp())
    .WithSummary("Đăng xuất khỏi các thiết bị khác (giữ phiên hiện tại)");
meApi.MapPut("/profile", async (HttpContext ctx, ProfileRequest r) => (await auth.UpdateProfileAsync(Me(ctx), r.Name, r.Phone, r.Email)).ToHttp())
    .WithSummary("Cập nhật hồ sơ cá nhân");
meApi.MapPost("/change-password", async (HttpContext ctx, ChangePasswordRequest r) => (await auth.ChangePasswordAsync(Me(ctx), r.CurrentPassword, r.NewPassword, BearerToken(ctx.Request))).ToHttp())
    .WithSummary("Đổi mật khẩu (các thiết bị khác bị đăng xuất)");
meApi.MapGet("/permissions", () => Results.Ok(Permissions.Matrix()))
    .WithSummary("Bảng phân quyền theo vai trò");

// ───────────────────────── Quản lý tài khoản ─────────────────────────
var usersApi = api.MapGroup("/users").WithTags("Tài khoản").AddEndpointFilterFactory(RequireUser);
usersApi.AddEndpointFilter(async (ctx, next) =>
    Permissions.CanManageAccounts(Me(ctx.HttpContext).Role) ? await next(ctx) : Forbidden("Chỉ quản trị viên và quản lý được quản lý tài khoản."));

usersApi.MapGet("/", () => Results.Ok(auth.ListUsers())).WithSummary("Danh sách tài khoản");
usersApi.MapPost("/", async (HttpContext ctx, CreateUserRequest r) => (await auth.CreateUserAsync(Me(ctx), r.Username, r.Name, r.Email, r.Phone, r.Role, r.Password)).ToHttp())
    .WithSummary("Tạo tài khoản").WithDescription("Quản lý cửa hàng không được tạo tài khoản Quản trị viên / Quản lý.");
usersApi.MapPut("/{id}", async (HttpContext ctx, string id, UpdateUserRequest r) => (await auth.UpdateUserAsync(Me(ctx), id, r.Name, r.Email, r.Phone, r.Role)).ToHttp())
    .WithSummary("Cập nhật thông tin / vai trò");
usersApi.MapPut("/{id}/status", async (HttpContext ctx, string id, StatusRequest r) => (await auth.SetStatusAsync(Me(ctx), id, r.Status)).ToHttp())
    .WithSummary("Khóa / mở khóa tài khoản").WithDescription("`status`: `active` hoặc `locked`. Khóa tài khoản sẽ đăng xuất mọi thiết bị.");
usersApi.MapPost("/{id}/reset-password", async (HttpContext ctx, string id, PasswordRequest r) => (await auth.AdminResetPasswordAsync(Me(ctx), id, r.Password)).ToHttp())
    .WithSummary("Đặt lại mật khẩu cho tài khoản");

// ───────────────────────── Đặt hàng online (khách hàng) ─────────────────────────
var shopApi = api.MapGroup("/shop").WithTags("Cửa hàng").AddEndpointFilterFactory(RequireUser);
shopApi.MapPost("/orders", async (HttpContext ctx, PlaceOrderRequest r) =>
{
    var me = Me(ctx);
    return me.Role == Roles.Customer ? (await shop.PlaceOrderAsync(me, r)).ToHttp() : Forbidden("Chỉ tài khoản khách hàng đặt hàng online. Nhân viên dùng màn hình Bán hàng.");
}).WithSummary("Đặt hàng").WithDescription("Server kiểm tra tồn kho, hạn dùng, thuốc kê đơn và mã khuyến mãi rồi mới trừ kho.");
shopApi.MapPost("/orders/{id}/cancel", async (HttpContext ctx, string id, CancelOrderRequest r) =>
    (await shop.CancelOrderAsync(Me(ctx), id, r.Reason)).ToHttp())
    .WithSummary("Hủy đơn hàng và hoàn lại tồn kho");

// ───────────────────────── Dữ liệu ─────────────────────────
var dataApi = api.MapGroup("/data").WithTags("Dữ liệu").AddEndpointFilterFactory(RequireUser);

dataApi.MapGet("/", async (HttpContext ctx) =>
{
    var me = Me(ctx);
    var all = await store.GetAllAsync();
    var sb = new StringBuilder("{\"data\":{");
    var versions = new Dictionary<string, string>();
    var first = true;
    foreach (var (k, v) in all)
    {
        if (!Permissions.CanRead(me.Role, k)) continue;
        if (!first) sb.Append(',');
        first = false;
        sb.Append(JsonSerializer.Serialize(k)).Append(':').Append(CollectionView.Filter(k, v, me));
        versions[k] = DataVersion.Of(v);
    }
    sb.Append("},\"versions\":").Append(JsonSerializer.Serialize(versions)).Append('}');
    return Results.Content(sb.ToString(), "application/json");
})
    .WithSummary("Lấy toàn bộ dữ liệu được phép xem")
    .WithDescription("Trả về `{ data: { tên: giá trị }, versions: { tên: phiên bản } }`. Chỉ gồm các collection vai trò hiện tại được đọc.");

dataApi.MapGet("/versions", async (HttpContext ctx) =>
{
    var me = Me(ctx);
    var all = await store.GetAllAsync();
    return Results.Ok(all.Where(p => Permissions.CanRead(me.Role, p.Key)).ToDictionary(p => p.Key, p => DataVersion.Of(p.Value)));
}).WithSummary("Phiên bản hiện tại của các collection (để giao diện biết khi nào cần tải lại)");

dataApi.MapGet("/{name}", async (HttpContext ctx, string name) =>
{
    if (!nameRule.IsMatch(name)) return Results.BadRequest(new { error = "Tên không hợp lệ" });
    var me = Me(ctx);
    if (!Permissions.CanRead(me.Role, name)) return Forbidden("Bạn không có quyền xem dữ liệu này.");
    var json = await store.GetAsync(name);
    if (json is null) return Results.NotFound();
    ctx.Response.Headers.ETag = $"\"{DataVersion.Of(json)}\"";
    return Results.Content(CollectionView.Filter(name, json, me), "application/json");
}).WithSummary("Lấy dữ liệu của một collection");

dataApi.MapPut("/{name}", async (HttpContext ctx, string name) =>
{
    if (!nameRule.IsMatch(name)) return Results.BadRequest(new { error = "Tên không hợp lệ" });
    var me = Me(ctx);
    if (!Permissions.CanWrite(me.Role, name)) return Forbidden($"Vai trò {Roles.LabelOf(me.Role)} không có quyền thay đổi dữ liệu này.");
    using var reader = new StreamReader(ctx.Request.Body, Encoding.UTF8);
    var body = await reader.ReadToEndAsync();
    try { using var _ = JsonDocument.Parse(body); }
    catch (JsonException) { return Results.BadRequest(new { error = "Dữ liệu không phải JSON hợp lệ" }); }

    await writeLock.Lock.WaitAsync();
    try
    {
        var old = await store.GetAsync(name);
        var current = DataVersion.Of(old);
        var expected = ctx.Request.Headers.IfMatch.ToString().Trim('"', ' ');
        // Dữ liệu trên server đã thay đổi kể từ lần tải gần nhất -> trả 409 để giao diện gộp thay đổi rồi gửi lại
        if (!string.IsNullOrEmpty(expected) && expected != current)
            return Results.Json(new { error = "Dữ liệu đã được người khác cập nhật.", version = current }, statusCode: StatusCodes.Status409Conflict);
        var audit = AuditDiff.Compute(name, old, body, me.Name);
        await store.SaveAsync(name, body, me.Name, audit);
        return Results.Ok(new { saved = true, changes = audit.Count, version = DataVersion.Of(body) });
    }
    finally { writeLock.Lock.Release(); }
})
    .WithSummary("Lưu (ghi đè) dữ liệu của một collection")
    .WithDescription("Body là JSON mới của cả collection. Header `If-Match: <version>` để tránh ghi đè dữ liệu người khác vừa sửa (trả 409). " +
                     "Người thao tác ghi vào nhật ký được lấy từ token đăng nhập.")
    .Accepts<JsonElement>("application/json");

// ───────────────────────── Nhật ký ─────────────────────────
api.MapGet("/audit", async (HttpContext ctx, int? limit, string? collection, string? entityId) =>
{
    var me = Me(ctx);
    var scoped = !string.IsNullOrWhiteSpace(collection) && me.Role != Roles.Customer && Permissions.CanRead(me.Role, collection);
    if (!Permissions.CanViewAudit(me.Role) && !scoped) return Forbidden("Bạn không có quyền xem nhật ký hoạt động.");
    var take = Math.Clamp(limit ?? 200, 1, 1000);
    var rows = await store.GetAuditAsync(string.IsNullOrWhiteSpace(entityId) ? take : 1000, string.IsNullOrWhiteSpace(collection) ? null : collection);
    if (!string.IsNullOrWhiteSpace(entityId)) rows = rows.Where(r => r.EntityId == entityId).Take(take).ToList();
    return Results.Ok(rows);
})
    .AddEndpointFilterFactory(RequireUser)
    .WithTags("Nhật ký")
    .WithSummary("Xem nhật ký hoạt động")
    .WithDescription("`limit`: 1–1000. `collection`: lọc theo collection. `entityId`: lọc theo mã bản ghi (vd: mã thuốc). " +
                     "Quản trị viên/quản lý xem tất cả; nhân viên khác chỉ xem nhật ký của collection mình được đọc.");

app.MapFallbackToFile("index.html");
app.Run();

record LoginRequest(string? Identifier, string? Password, bool Remember);
record RegisterRequest(string? Name, string? Email, string? Phone, string? Username, string? Password);
record OtpVerifyRequest(string? ChallengeId, string? Code);
record ChallengeRequest(string? ChallengeId);
record ForgotRequest(string? Identifier);
record ResetRequest(string? ResetToken, string? Password);
record ProfileRequest(string? Name, string? Phone, string? Email);
record ChangePasswordRequest(string? CurrentPassword, string? NewPassword);
record CreateUserRequest(string? Username, string? Name, string? Email, string? Phone, string? Role, string? Password);
record UpdateUserRequest(string? Name, string? Email, string? Phone, string? Role);
record StatusRequest(string? Status);
record PasswordRequest(string? Password);
