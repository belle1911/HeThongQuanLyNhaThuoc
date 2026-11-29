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
// Cấu hình riêng trên máy (không đưa lên GitHub): tài khoản nhận tiền, mật khẩu SMTP...
// Biến môi trường (vd Payment__AccountNo trên Render) và tham số dòng lệnh vẫn được ưu tiên hơn file này.
{
    var sources = builder.Configuration.Sources;
    var lastAppSettings = sources.Select((s, i) => (s, i)).Where(x => x.s is Microsoft.Extensions.Configuration.FileConfigurationSource f && f.Path?.StartsWith("appsettings") == true)
        .Select(x => x.i).DefaultIfEmpty(-1).Max();
    sources.Insert(lastAppSettings + 1, new Microsoft.Extensions.Configuration.Json.JsonConfigurationSource { Path = "appsettings.Local.json", Optional = true, ReloadOnChange = true });
}

// Chọn nơi lưu dữ liệu: "File" (mặc định, chạy ngay) hoặc "Oracle" (khi Docker/Oracle đã sẵn sàng)
var dataDir = Path.Combine(builder.Environment.ContentRootPath, builder.Configuration["Storage:DataDir"] ?? "data");
var seedDir = Directory.Exists(Path.Combine(builder.Environment.ContentRootPath, "Seed"))
    ? Path.Combine(builder.Environment.ContentRootPath, "Seed")
    : Path.Combine(AppContext.BaseDirectory, "Seed");
// Postgres (Neon / Supabase miễn phí) cho bản online: dữ liệu không mất khi Render ngủ / khởi động lại / deploy.
// Bật bằng Storage:Provider=Postgres + ConnectionStrings:Postgres, hoặc chỉ cần đặt biến môi trường DATABASE_URL.
var postgresUrl = builder.Configuration.GetConnectionString("Postgres") is { Length: > 0 } pg ? pg : builder.Configuration["DATABASE_URL"];
var provider = builder.Configuration["Storage:Provider"] ?? (!string.IsNullOrWhiteSpace(postgresUrl) ? "Postgres" : "File");
IDataStore store = provider.Equals("Postgres", StringComparison.OrdinalIgnoreCase)
    ? new PostgresDataStore(postgresUrl ?? throw new InvalidOperationException("Thiếu ConnectionStrings:Postgres hoặc DATABASE_URL."))
    : provider.Equals("Oracle", StringComparison.OrdinalIgnoreCase)
    ? new OracleDataStore(builder.Configuration.GetConnectionString("Oracle")
        ?? throw new InvalidOperationException("Thiếu ConnectionStrings:Oracle trong appsettings."),
        dataDir, LoggerFactory.Create(lb => lb.AddSimpleConsole(o => o.SingleLine = true)).CreateLogger<OracleDataStore>())
    : new JsonFileStore(dataDir);
builder.Services.AddSingleton(store);
builder.Services.AddSingleton<DataWriteLock>();
builder.Services.AddSingleton<OtpSender>();
// Khóa ký token đăng nhập: Auth:TokenKey, nếu không có thì dùng Proxy:Key (đã đặt trên Render) để token không mất hiệu lực khi server khởi động lại
builder.Services.AddSingleton(sp => new AuthService(dataDir, seedDir, sp.GetRequiredService<OtpSender>(), sp.GetRequiredService<ILogger<AuthService>>(),
    builder.Configuration["Auth:TokenKey"] is { Length: > 0 } tk ? tk : builder.Configuration["Proxy:Key"]));
builder.Services.AddSingleton<ShopService>();

// Giới hạn số lần gọi API xác thực theo địa chỉ IP (chống dò mật khẩu / spam OTP)
// Chạy sau Nginx (VPS) và/hoặc Vercel: lấy IP và giao thức gốc từ header X-Forwarded-*.
// Cổng backend chỉ mở cho Nginx trên cùng máy (127.0.0.1:5000) nên tin header do Nginx thêm vào (1 chặng).
builder.Services.Configure<Microsoft.AspNetCore.Builder.ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = Microsoft.AspNetCore.HttpOverrides.ForwardedHeaders.XForwardedFor | Microsoft.AspNetCore.HttpOverrides.ForwardedHeaders.XForwardedProto;
    o.KnownNetworks.Clear();
    o.KnownProxies.Clear();
    o.ForwardLimit = 1;
});
var proxyKey = builder.Configuration["Proxy:Key"];

/// IP người dùng: nếu request đi qua proxy Vercel có đúng khóa bí mật (Proxy:Key) thì dùng IP proxy báo lại,
/// ngược lại dùng IP kết nối (đã xử lý X-Forwarded-For từ Nginx).
string ClientIp(HttpContext http)
{
    if (!string.IsNullOrEmpty(proxyKey) && http.Request.Headers["X-PharmaSoft-Proxy-Key"].ToString() == proxyKey
        && http.Request.Headers["X-PharmaSoft-Client-IP"].ToString() is { Length: > 0 } ip)
        return ip;
    return http.Connection.RemoteIpAddress?.ToString() ?? "unknown";
}

builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.OnRejected = async (ctx, ct) => await ctx.HttpContext.Response.WriteAsJsonAsync(new { error = "Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút." }, ct);
    o.AddPolicy("auth", http => RateLimitPartition.GetFixedWindowLimiter(
        ClientIp(http),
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
await DataMaintenance.RunAsync(store, app.Logger);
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
app.UseForwardedHeaders();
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
// Thân hàm có return tường minh: lambda chỉ nhận HttpContext dạng biểu thức sẽ bị hiểu là RequestDelegate (mất kết quả, không lên Swagger)
meApi.MapPost("/logout-others", async (HttpContext ctx) => { var result = await auth.LogoutOthersAsync(Me(ctx), BearerToken(ctx.Request)); return result.ToHttp(); })
    .WithSummary("Đăng xuất khỏi các thiết bị khác (giữ phiên hiện tại)")
    .WithDescription("Mọi token cũ của tài khoản hết hiệu lực. Phản hồi có `token` mới cho thiết bị đang dùng, client cần thay token đang lưu.");
meApi.MapPut("/profile", async (HttpContext ctx, ProfileRequest r) => (await auth.UpdateProfileAsync(Me(ctx), r.Name, r.Phone, r.Email, r.Avatar, r.RemoveAvatar)).ToHttp())
    .WithSummary("Cập nhật hồ sơ cá nhân")
    .WithDescription("Các trường để trống giữ nguyên. `avatar`: ảnh đại diện dạng data URL (tối đa ~300KB); `removeAvatar: true` để xóa ảnh. Đổi số điện thoại sẽ mất trạng thái đã xác minh.");
meApi.MapPost("/phone/send-otp", async (HttpContext ctx, PhoneOtpRequest r) => (await auth.BeginPhoneVerifyAsync(Me(ctx), r.Phone)).ToHttp())
    .WithSummary("Xác minh số điện thoại (bước 1: gửi OTP)")
    .WithDescription("Chưa tích hợp nhà cung cấp SMS: mã được gửi qua email nếu có SMTP, nếu không thì trả về trong `devOtp` (chế độ demo). Hết hạn 5 phút, sai tối đa 5 lần.");
meApi.MapPost("/phone/verify", async (HttpContext ctx, OtpVerifyRequest r) => (await auth.CompletePhoneVerifyAsync(Me(ctx), r.ChallengeId, r.Code)).ToHttp())
    .WithSummary("Xác minh số điện thoại (bước 2: nhập OTP)");
meApi.MapPost("/change-password", async (HttpContext ctx, ChangePasswordRequest r) => (await auth.ChangePasswordAsync(Me(ctx), r.CurrentPassword, r.NewPassword, BearerToken(ctx.Request))).ToHttp())
    .WithSummary("Đổi mật khẩu (các thiết bị khác bị đăng xuất)")
    .WithDescription("Mọi token cũ của tài khoản hết hiệu lực. Phản hồi có `token` mới cho thiết bị đang dùng, client cần thay token đang lưu.");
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
}).WithSummary("Khách đặt hàng online").WithDescription("Server kiểm tra tồn kho, hạn dùng, thuốc kê đơn và mã khuyến mãi, rồi trừ tồn sản phẩm và trừ theo lô hết hạn sớm nhất trước (FEFO). Đơn có thuốc kê đơn chuyển sang trạng thái chờ dược sĩ duyệt. Tự tạo thông báo đơn mới cho nhân viên.");
shopApi.MapPost("/orders/{id}/cancel", async (HttpContext ctx, string id, CancelOrderRequest r) =>
    (await shop.CancelOrderAsync(Me(ctx), id, r.Reason)).ToHttp())
    .WithSummary("Khách hủy đơn hàng của mình")
    .WithDescription("Hoàn lại tồn sản phẩm và đúng các lô đã trừ (FEFO). Không hủy được đơn đang giao hoặc đã hoàn tất.");


// ───────────────────────── Bán hàng tại quầy & xử lý đơn (nhân viên) ─────────────────────────
var salesRoles = new[] { Roles.Admin, Roles.Pharmacist };
var posApi = api.MapGroup("/pos").WithTags("Bán hàng tại quầy").AddEndpointFilterFactory(RequireUser);
posApi.MapPost("/checkout", async (HttpContext ctx, PosCheckoutRequest r) =>
{
    var me = Me(ctx);
    if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được bán hàng tại quầy.");
    return (await shop.PosCheckoutAsync(me, r)).ToHttp();
})
    .WithSummary("Thanh toán đơn bán tại quầy")
    .WithDescription("Trong một lần xử lý: kiểm tra tồn kho và hạn dùng, áp mã khuyến mãi, kiểm tra tiền khách đưa (tiền mặt), " +
                     "trừ tồn sản phẩm và trừ theo lô hết hạn sớm nhất trước (FEFO), tạo đơn/hóa đơn, cộng điểm thành viên (1 điểm / 10.000 VNĐ). " +
                     "`paymentMethod`: Tiền mặt | Chuyển khoản | Thanh toán QR. `customerId`: mã khách trong danh sách thành viên POS (để trống = khách lẻ).");

var ordersApi = api.MapGroup("/orders").WithTags("Đơn hàng").AddEndpointFilterFactory(RequireUser);
ordersApi.MapPost("/{id}/status", async (HttpContext ctx, string id, OrderStatusRequest r) =>
{
    var me = Me(ctx);
    if (me.Role == Roles.Customer) return Forbidden("Khách hàng không được cập nhật trạng thái đơn.");
    return (await shop.UpdateOrderStatusAsync(me, id, r)).ToHttp();
})
    .WithSummary("Xử lý đơn online (duyệt đơn thuốc / giao hàng / hoàn tất / xác nhận thanh toán)")
    .WithDescription("`action`: `approve-prescription` (dược sĩ duyệt đơn có thuốc kê đơn) → `ship` (đang giao) → `complete` (hoàn tất, đơn COD tự chuyển Đã thanh toán); " +
                     "`confirm-payment` xác nhận đã nhận chuyển khoản; `confirm-refund` xác nhận đã hoàn tiền cho đơn đã hủy đang `Chờ hoàn tiền`. Mỗi bước ghi vào lịch sử đơn và gửi thông báo cho khách hàng.");
ordersApi.MapPost("/{id}/cancel", async (HttpContext ctx, string id, CancelOrderRequest r) => (await shop.CancelOrderAsync(Me(ctx), id, r.Reason)).ToHttp())
    .WithSummary("Hủy đơn hàng (nhân viên hoặc chính khách hàng đặt đơn)")
    .WithDescription("Hoàn lại tồn sản phẩm và đúng các lô đã trừ. Không hủy được đơn đang giao hoặc đã hoàn tất. " +
                     "Đơn chuyển khoản đã xác nhận nhận tiền thì chuyển sang `Chờ hoàn tiền`, nhân viên xác nhận bằng `action: confirm-refund`.");

// ───────────────────────── Danh mục thuốc ─────────────────────────
var catalogRoles = new[] { Roles.Admin, Roles.Pharmacist, Roles.Warehouse };
var categoriesApi = api.MapGroup("/categories").WithTags("Danh mục thuốc").AddEndpointFilterFactory(RequireUser);
categoriesApi.MapPost("/", async (HttpContext ctx, CategorySaveRequest r) =>
{
    if (!catalogRoles.Contains(Me(ctx).Role)) return Forbidden("Bạn không có quyền sửa danh mục thuốc.");
    return (await shop.SaveCategoryAsync(Me(ctx), r)).ToHttp();
})
    .WithSummary("Thêm / sửa danh mục thuốc")
    .WithDescription("`id` trống = thêm mới (mã DMxxx tự tăng, không trùng). Tên bắt buộc, không trùng. Đổi tên thì cập nhật danh mục của các thuốc và khuyến mãi `Danh mục <tên>`.");
categoriesApi.MapDelete("/{id}", async (HttpContext ctx, string id) =>
{
    if (!catalogRoles.Contains(Me(ctx).Role)) return Forbidden("Bạn không có quyền xóa danh mục thuốc.");
    return (await shop.DeleteCategoryAsync(Me(ctx), id)).ToHttp();
})
    .WithSummary("Xóa danh mục thuốc")
    .WithDescription("Chỉ xóa được danh mục không còn thuốc nào.");

// ───────────────────────── Chứng từ kho ─────────────────────────
var stockRoles = new[] { Roles.Admin, Roles.Warehouse };
var inventoryApi = api.MapGroup("/inventory").WithTags("Kho").AddEndpointFilterFactory(RequireUser);
inventoryApi.MapPost("/{type}", async (HttpContext ctx, string type, InventoryDocRequest r) =>
{
    if (!stockRoles.Contains(Me(ctx).Role)) return Forbidden("Chỉ nhân viên kho và quản trị viên được lập chứng từ kho.");
    return (await shop.SaveInventoryDocAsync(Me(ctx), type, r)).ToHttp();
})
    .WithSummary("Tạo / sửa chứng từ kho (chưa duyệt)")
    .WithDescription("`type`: `receipts` (nhập) | `issues` (xuất) | `transfers` (điều chuyển) | `stocktakes` (kiểm kê). Body `{ document: {...} }`, có `id` thì sửa chứng từ chưa xử lý. " +
                     "Nhập: `productId`/`medicine`, `supplier`, `batch` (số lô mới hoặc lô sẵn có cùng thuốc, cùng hạn), `warehouse`, `manufactured`, `expiry` (chưa hết hạn, sau ngày sản xuất), `price` ≥ 0, `quantity` ≥ 1. " +
                     "Xuất: `batch` + `warehouse`, `reason`, `quantity` ≤ tồn lô. Điều chuyển: `source` ≠ `destination`. Kiểm kê: `warehouse`, `actual` (số thực tế).");
inventoryApi.MapPost("/{type}/{id}/approve", async (HttpContext ctx, string type, string id) =>
{
    if (!stockRoles.Contains(Me(ctx).Role)) return Forbidden("Chỉ nhân viên kho và quản trị viên được duyệt chứng từ kho.");
    return (await shop.ApproveInventoryDocAsync(Me(ctx), type, id)).ToHttp();
})
    .WithSummary("Duyệt chứng từ kho")
    .WithDescription("Kiểm tra lại với tồn hiện tại rồi đổi tồn theo đúng lô (số lô + kho); sau đó tồn bán được, hạn dùng, trạng thái của sản phẩm tính lại theo các lô còn hạn.");
inventoryApi.MapPost("/{type}/{id}/cancel", async (HttpContext ctx, string type, string id) =>
{
    if (!stockRoles.Contains(Me(ctx).Role)) return Forbidden("Chỉ nhân viên kho và quản trị viên được hủy chứng từ kho.");
    return (await shop.CancelInventoryDocAsync(Me(ctx), type, id)).ToHttp();
})
    .WithSummary("Hủy chứng từ kho chưa duyệt");

// ───────────────────────── Trả hàng ─────────────────────────
var returnsApi = api.MapGroup("/returns").WithTags("Trả hàng").AddEndpointFilterFactory(RequireUser);
returnsApi.MapPost("/", async (HttpContext ctx, ReturnCreateRequest r) =>
{
    var me = Me(ctx);
    if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được tạo phiếu trả hàng.");
    return (await shop.CreateReturnAsync(me, r)).ToHttp();
})
    .WithSummary("Tạo phiếu trả hàng (chờ duyệt)")
    .WithDescription("`invoiceId` (mã hóa đơn HD...), `productId`, `quantity`, `reason`. Chỉ trả hóa đơn đã thanh toán của đơn đã hoàn tất, không vượt số đã mua (tính cả phiếu đang chờ). " +
                     "Server tự tính tiền hoàn: giá sau giảm giá sản phẩm, đã chia phần giảm của mã khuyến mãi, tổng hoàn không vượt tiền hàng khách đã trả.");
returnsApi.MapPost("/{id}/approve", async (HttpContext ctx, string id) =>
{
    var me = Me(ctx);
    if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được duyệt trả hàng.");
    return (await shop.ApproveReturnAsync(me, id)).ToHttp();
})
    .WithSummary("Duyệt phiếu trả hàng")
    .WithDescription("Nhập lại hàng vào đúng các lô đã bán, đồng bộ tồn sản phẩm, trừ điểm thành viên đã cộng (1 điểm / 10.000 VNĐ hoàn), " +
                     "chuyển hóa đơn sang `Hoàn tiền một phần` hoặc `Đã hoàn tiền` và báo cho khách hàng.");
returnsApi.MapPost("/{id}/reject", async (HttpContext ctx, string id, ReturnDecisionRequest r) =>
{
    var me = Me(ctx);
    if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được từ chối trả hàng.");
    return (await shop.RejectReturnAsync(me, id, r)).ToHttp();
})
    .WithSummary("Từ chối phiếu trả hàng")
    .WithDescription("`note`: lý do từ chối (tùy chọn). Phiếu bị từ chối không tính vào số lượng đã trả.");

// ───────────────────────── Khuyến mãi ─────────────────────────
var promoApi = api.MapGroup("/promotions").WithTags("Khuyến mãi").AddEndpointFilterFactory(RequireUser);
promoApi.MapPost("/check", async (HttpContext ctx, PromotionCheckRequest r) => (await shop.CheckPromotionAsync(Me(ctx), r)).ToHttp())
    .WithSummary("Kiểm tra mã khuyến mãi cho giỏ hàng (không trừ lượt)")
    .WithDescription("Trả về `ok`, `amount` (số tiền giảm), `eligibleAmount` (giá trị được áp dụng) và `message`. Quy tắc giống hệt khi thanh toán: " +
                     "đơn tối thiểu và tiền giảm tính trên giá đã trừ giảm giá sản phẩm; phạm vi Toàn bộ đơn hàng / Danh mục <tên> / Thuốc được chọn / Khách hàng mới; " +
                     "giới hạn tổng lượt và số lần mỗi khách (`perCustomer`). Khách hàng được kiểm tra theo chính tài khoản; nhân viên truyền `customerId` của khách POS (để trống = khách lẻ).");
promoApi.MapGet("/available", async () => Results.Ok(await shop.AvailablePromotionsAsync()))
    .WithSummary("Danh sách mã khuyến mãi đang hoạt động")
    .WithDescription("Thông tin công khai (mã, tên, điều kiện, hạn dùng, số lượt còn lại) để khách hàng chọn mã khi đặt hàng.");
promoApi.MapPost("/save", async (HttpContext ctx, PromotionSaveRequest r) =>
{
    var me = Me(ctx);
    if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được quản lý khuyến mãi.");
    return (await shop.SavePromotionAsync(me, r)).ToHttp();
})
    .WithSummary("Tạo hoặc cập nhật chương trình khuyến mãi")
    .WithDescription("`originalCode`: mã đang sửa (để trống = tạo mới); `promotion`: { code, name, start, end, type, value, minimum, maximum, applies, productIds, limit, perCustomer, status }. " +
                     "Server kiểm tra: mã 3–20 ký tự không trùng, ngày DD/MM/YYYY có thật và kết thúc sau bắt đầu, % ≤ 100, giảm cố định cần đơn tối thiểu ≥ số tiền giảm, " +
                     "giới hạn lượt ≥ số lượt đã dùng, danh mục / thuốc áp dụng phải tồn tại. Số lượt đã dùng (`used`) do server đếm, không sửa được; mã đã có lượt dùng không đổi mã được.");
promoApi.MapPost("/{code}/status", async (HttpContext ctx, string code, PromotionStatusRequest r) =>
{
    var me = Me(ctx);
    if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được quản lý khuyến mãi.");
    return (await shop.SetPromotionStatusAsync(me, code, r)).ToHttp();
})
    .WithSummary("Tạm dừng / kích hoạt chương trình khuyến mãi")
    .WithDescription("`status`: `Đang hoạt động` hoặc `Tạm dừng`. Chỉ đổi trạng thái, không đụng tới số lượt đã dùng.");
promoApi.MapDelete("/{code}", async (HttpContext ctx, string code) =>
{
    var me = Me(ctx);
    if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được quản lý khuyến mãi.");
    return (await shop.DeletePromotionAsync(me, code)).ToHttp();
})
    .WithSummary("Xóa chương trình khuyến mãi")
    .WithDescription("Chỉ xóa được mã chưa có lượt dùng và chưa có đơn hàng nào áp dụng; mã đã dùng thì tạm dừng thay vì xóa.");

// ───────────────────────── Thanh toán chuyển khoản (VietQR) ─────────────────────────
api.MapGet("/payment/transfer", async (HttpContext ctx, IConfiguration cfg, string? orderId, double? amount, string? content) =>
{
    var me = Me(ctx);
    var pay = PaymentOptions.From(cfg);
    if (!pay.Configured) return Results.Ok(new { configured = false, message = "Nhà thuốc chưa cấu hình tài khoản nhận chuyển khoản (mục Payment trong cấu hình)." });
    double total; string note; string? paymentStatus = null;
    if (!string.IsNullOrWhiteSpace(orderId))
    {
        // Đơn online: số tiền và nội dung lấy từ chính đơn hàng trên server
        var orders = System.Text.Json.Nodes.JsonNode.Parse(await store.GetAsync("orders") ?? "[]") as System.Text.Json.Nodes.JsonArray ?? new();
        var order = orders.FirstOrDefault(o => ShopService.Str(o, "id") == orderId || ShopService.Str(o, "invoiceId") == orderId);
        if (order == null) return Results.NotFound(new { error = "Không tìm thấy đơn hàng." });
        if (me.Role == Roles.Customer && ShopService.Str(order, "customerId") != me.Id) return Forbidden("Đây không phải đơn hàng của bạn.");
        if (me.Role != Roles.Customer && !salesRoles.Contains(me.Role)) return Forbidden("Bạn không có quyền xem thanh toán của đơn này.");
        total = ShopService.Num(order, "total"); note = ShopService.Str(order, "id"); paymentStatus = ShopService.Str(order, "paymentStatus");
    }
    else
    {
        // Quầy POS: dược sĩ tạo mã trước khi xuất hóa đơn
        if (!salesRoles.Contains(me.Role)) return Forbidden("Chỉ dược sĩ và quản trị viên được tạo mã thanh toán tại quầy.");
        if (amount is not > 0) return Results.BadRequest(new { error = "Số tiền phải lớn hơn 0." });
        total = Math.Round(amount.Value); note = content ?? "";
    }
    var bin = VietQr.BinOf(pay.BankId)!;
    var cleanNote = VietQr.CleanContent(note);
    return Results.Ok(new
    {
        configured = true, bankId = pay.BankId, bankName = VietQr.BankNameOf(pay.BankId), accountNo = pay.AccountNo, accountName = pay.AccountName,
        amount = total, content = cleanNote, paymentStatus, payload = VietQr.Payload(bin, pay.AccountNo, total, cleanNote),
        // Có webhook ngân hàng (SePay) thì hệ thống tự xác nhận khi tiền về
        autoConfirm = !string.IsNullOrWhiteSpace(cfg["Payment:WebhookKey"]),
    });
})
    .AddEndpointFilterFactory(RequireUser)
    .WithTags("Thanh toán")
    .WithSummary("Thông tin chuyển khoản và chuỗi mã VietQR")
    .WithDescription("Đơn online: `orderId` (khách hàng chỉ xem đơn của mình) — số tiền = tổng đơn, nội dung = mã đơn. " +
                     "Tại quầy (dược sĩ / quản trị viên): `amount` + `content` (mã tham chiếu). Trả về ngân hàng, số tài khoản, tên chủ tài khoản và `payload` " +
                     "theo chuẩn VietQR (EMVCo) để giao diện vẽ mã QR; mọi app ngân hàng quét được. Tài khoản nhận tiền đặt ở cấu hình `Payment:BankId`, `Payment:AccountNo`, `Payment:AccountName`.");

// Webhook SePay: ngân hàng báo tiền về → tự xác nhận thanh toán. Xác thực bằng header "Authorization: Apikey <Payment:WebhookKey>".
api.MapPost("/payment/webhook/sepay", async (HttpContext ctx, IConfiguration cfg) =>
{
    var key = cfg["Payment:WebhookKey"]?.Trim();
    if (string.IsNullOrEmpty(key)) return Results.Json(new { success = false, error = "Chưa cấu hình Payment:WebhookKey." }, statusCode: StatusCodes.Status503ServiceUnavailable);
    var auth = ctx.Request.Headers.Authorization.ToString().Trim();
    var given = auth.StartsWith("Apikey ", StringComparison.OrdinalIgnoreCase) ? auth[7..].Trim() : auth;
    if (!System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(given), Encoding.UTF8.GetBytes(key)))
        return Results.Json(new { success = false, error = "Sai khóa webhook." }, statusCode: StatusCodes.Status401Unauthorized);
    System.Text.Json.Nodes.JsonNode? body;
    try { body = await System.Text.Json.Nodes.JsonNode.ParseAsync(ctx.Request.Body); }
    catch (JsonException) { return Results.BadRequest(new { success = false, error = "Dữ liệu không phải JSON." }); }
    var tx = new BankTransfer(ShopService.Str(body, "id"), ShopService.Str(body, "gateway"), ShopService.Str(body, "accountNumber"),
        ShopService.Str(body, "content") is { Length: > 0 } c ? c : ShopService.Str(body, "description"), ShopService.Str(body, "transferType"),
        ShopService.Num(body, "transferAmount"), ShopService.Str(body, "referenceCode"), ShopService.Str(body, "transactionDate"));
    return Results.Ok(await shop.ReceiveBankTransferAsync(tx, PaymentOptions.From(cfg).AccountNo));
})
    .WithTags("Thanh toán")
    .WithSummary("Webhook SePay: nhận thông báo tiền về tài khoản")
    .WithDescription("SePay gọi khi tài khoản nhận tiền, header `Authorization: Apikey <khóa>` (cấu hình `Payment:WebhookKey`). " +
                     "Body theo SePay: `id`, `gateway`, `accountNumber`, `content`, `transferType` (in/out), `transferAmount`, `referenceCode`, `transactionDate`. " +
                     "Nội dung chứa mã đơn online (DH...) và đủ tiền → đơn chuyển `Đã thanh toán`; chứa mã quầy (PS...) → màn hình bán hàng tự hoàn tất. Giao dịch gửi lại (trùng `id`) được bỏ qua.");
api.MapGet("/payment/received", async (HttpContext ctx, string? reference, double? amount) =>
{
    if (!salesRoles.Contains(Me(ctx).Role)) return Forbidden("Chỉ dược sĩ và quản trị viên.");
    return Results.Ok(await shop.PosTransferStatusAsync(reference ?? "", amount ?? 0));
})
    .AddEndpointFilterFactory(RequireUser)
    .WithTags("Thanh toán")
    .WithSummary("Tại quầy: kiểm tra đã nhận chuyển khoản cho mã tham chiếu chưa")
    .WithDescription("`reference`: mã PS... in trên mã QR, `amount`: số tiền cần thu. Trả `received` (tổng đã nhận) và `enough`.");

// ───────────────────────── Chat dược sĩ ─────────────────────────
api.MapPost("/chat/messages", async (HttpContext ctx, ChatSendRequest r) => (await shop.SendChatAsync(Me(ctx), r)).ToHttp())
    .AddEndpointFilterFactory(RequireUser)
    .WithTags("Chat dược sĩ")
    .WithSummary("Gửi tin nhắn chat dược sĩ")
    .WithDescription("Mỗi khách hàng có cuộc trò chuyện riêng. Khách hàng: gửi `text` (tùy chọn `doctorId` = dược sĩ đã chọn), tin được gắn với tài khoản của chính mình. " +
                     "Dược sĩ / Quản trị viên: gửi `text` + `customerId` để trả lời khách đó. Đọc tin nhắn qua `GET /api/data/live-chat` " +
                     "(khách hàng chỉ nhận tin của mình). Không ghi đè collection `live-chat` trực tiếp được.");

// ───────────────────────── Thông báo ─────────────────────────
api.MapPost("/notices/read", async (HttpContext ctx, NoticeReadRequest r) => (await shop.MarkNoticesReadAsync(Me(ctx), r.Ids)).ToHttp())
    .AddEndpointFilterFactory(RequireUser)
    .WithTags("Thông báo")
    .WithSummary("Đánh dấu thông báo đã đọc")
    .WithDescription("`ids`: danh sách mã thông báo; để trống = đánh dấu tất cả. Khách hàng chỉ đánh dấu được thông báo của mình.");

// ───────────────────────── Tìm kiếm toàn hệ thống ─────────────────────────
api.MapGet("/search", async (HttpContext ctx, string? q) =>
{
    var me = Me(ctx);
    var term = (q ?? "").Trim().ToLowerInvariant();
    if (term.Length < 2) return Results.Ok(new { products = Array.Empty<object>(), orders = Array.Empty<object>(), customers = Array.Empty<object>() });
    var digits = new string(term.Where(char.IsDigit).ToArray());
    async Task<IEnumerable<System.Text.Json.Nodes.JsonNode>> Load(string name)
    {
        if (!Permissions.CanRead(me.Role, name) || await store.GetAsync(name) is not { } json) return Array.Empty<System.Text.Json.Nodes.JsonNode>();
        return System.Text.Json.Nodes.JsonNode.Parse(CollectionView.Filter(name, json, me)) is System.Text.Json.Nodes.JsonArray a ? a.Where(x => x != null)!.Cast<System.Text.Json.Nodes.JsonNode>() : Array.Empty<System.Text.Json.Nodes.JsonNode>();
    }
    bool Hit(System.Text.Json.Nodes.JsonNode n, params string[] keys) => keys.Any(k => n[k]?.ToString() is { } v && (v.ToLowerInvariant().Contains(term) || (digits.Length >= 3 && new string(v.Where(char.IsDigit).ToArray()).Contains(digits))));
    var products = (await Load("products")).Where(p => Hit(p, "id", "name", "barcode", "ingredient")).Take(6)
        .Select(p => new { id = p["id"]?.ToString(), name = p["name"]?.ToString(), detail = $"{p["category"]} • tồn {p["stock"]} {p["unit"]}" });
    var orders = (await Load("orders")).Where(o => Hit(o, "id", "invoiceId", "customerName", "phone")).Take(6)
        .Select(o => new { id = o["id"]?.ToString(), invoiceId = o["invoiceId"]?.ToString(), name = o["customerName"]?.ToString(), detail = $"{o["createdAt"]} • {o["orderStatus"]}" });
    var customers = (await Load("partners-customer")).Concat(await Load("pos-customers")).Where(c => Hit(c, "id", "name", "phone"))
        .GroupBy(c => new string((c["phone"]?.ToString() ?? "").Where(char.IsDigit).ToArray())).Select(g => g.First()).Take(6)
        .Select(c => new { id = c["id"]?.ToString(), name = c["name"]?.ToString(), detail = $"{c["phone"]} • {c["level"] ?? c["status"]}" });
    return Results.Ok(new { products, orders, customers });
})
    .AddEndpointFilterFactory(RequireUser)
    .WithTags("Tìm kiếm")
    .WithSummary("Tìm kiếm thuốc, đơn hàng/hóa đơn, khách hàng")
    .WithDescription("Tìm theo mã, tên, mã vạch, hoạt chất, số điện thoại (tối thiểu 2 ký tự). Chỉ trả về dữ liệu vai trò hiện tại được xem; mỗi nhóm tối đa 6 kết quả.");

// ───────────────────────── Email ─────────────────────────
api.MapPost("/mail/invoice", async (HttpContext ctx, MailRequest r, OtpSender mailer) =>
{
    if (string.IsNullOrWhiteSpace(r.To) || !Regex.IsMatch(r.To.Trim(), @"^[^\s@]+@[^\s@]+\.[^\s@]+$")) return Results.BadRequest(new { error = "Email người nhận không hợp lệ." });
    if (string.IsNullOrWhiteSpace(r.Html) || r.Html.Length > 500_000) return Results.BadRequest(new { error = "Nội dung hóa đơn không hợp lệ." });
    if (!mailer.SmtpConfigured) return Results.Json(new { error = "Máy chủ chưa cấu hình SMTP để gửi email. Hãy điền mục Smtp trong appsettings.json." }, statusCode: StatusCodes.Status503ServiceUnavailable);
    var ok = await mailer.SendMailAsync(r.To.Trim(), string.IsNullOrWhiteSpace(r.Subject) ? "PHARMASOFT - Hóa đơn" : r.Subject.Trim(), r.Html, html: true);
    return ok ? Results.Ok(new { message = $"Đã gửi hóa đơn tới {r.To.Trim()}." }) : Results.Json(new { error = "Gửi email thất bại. Vui lòng kiểm tra cấu hình SMTP." }, statusCode: StatusCodes.Status502BadGateway);
})
    .AddEndpointFilterFactory(RequireUser)
    .RequireRateLimiting("auth")
    .WithTags("Email")
    .WithSummary("Gửi hóa đơn qua email")
    .WithDescription("Gửi nội dung hóa đơn (HTML) tới email khách hàng qua SMTP. Trả 503 nếu máy chủ chưa cấu hình SMTP.");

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
        // Thuốc: kiểm tra dữ liệu, giữ tồn / hạn dùng do server tính theo lô, chặn xóa / đổi mã thuốc đã có giao dịch
        if (name == "products")
        {
            var (productError, normalized) = CatalogGuard.ApplyProducts(old, body, await store.GetAsync("inventory-stock"), await store.GetAsync("orders"),
                await store.GetAsync("invoices"), await store.GetAsync("returns"), await store.GetAsync("categories"));
            if (productError != null) return Results.BadRequest(new { error = productError });
            body = normalized;
        }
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
record ProfileRequest(string? Name, string? Phone, string? Email, string? Avatar, bool RemoveAvatar);
record PhoneOtpRequest(string? Phone);
record NoticeReadRequest(List<double>? Ids);
record MailRequest(string? To, string? Subject, string? Html);
record ChangePasswordRequest(string? CurrentPassword, string? NewPassword);
record CreateUserRequest(string? Username, string? Name, string? Email, string? Phone, string? Role, string? Password);
record UpdateUserRequest(string? Name, string? Email, string? Phone, string? Role);
record StatusRequest(string? Status);
record PasswordRequest(string? Password);
