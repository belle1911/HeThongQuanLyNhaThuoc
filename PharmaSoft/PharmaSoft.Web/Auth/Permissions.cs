namespace PharmaSoft.Web.Auth;

/// <summary>Các vai trò trong hệ thống, nhãn hiển thị và menu được phép truy cập.</summary>
public static class Roles
{
    public const string Admin = "admin";
    public const string Pharmacist = "pharmacist";
    public const string Warehouse = "warehouse";
    public const string Customer = "customer";

    public static readonly string[] All = { Admin, Pharmacist, Warehouse, Customer };
    public static readonly string[] Staff = { Admin, Pharmacist, Warehouse };

    /// <summary>
    /// Vai trò cũ đã bỏ và vai trò thay thế, dùng để chuyển tài khoản cũ khi server khởi động:
    /// Quản lý cửa hàng gộp vào Quản trị viên, Thu ngân gộp vào Dược sĩ, Dược sĩ nhận việc trả lời chat thay Bác sĩ.
    /// </summary>
    public static readonly Dictionary<string, string> Legacy = new()
    {
        ["manager"] = Admin,
        ["cashier"] = Pharmacist,
        ["doctor"] = Pharmacist,
    };

    /// <summary>Tài khoản mẫu của các vai trò đã bỏ, bị xóa khỏi dữ liệu khi server khởi động.</summary>
    public static readonly HashSet<string> RemovedDemoUsernames = new(StringComparer.OrdinalIgnoreCase) { "manager01", "cashier01", "doctor01" };

    public static readonly Dictionary<string, string> Labels = new()
    {
        [Admin] = "Quản trị viên",
        [Pharmacist] = "Dược sĩ",
        [Warehouse] = "Nhân viên kho",
        [Customer] = "Khách hàng",
    };

    public static readonly Dictionary<string, string> Descriptions = new()
    {
        [Admin] = "Toàn quyền quản trị và điều hành nhà thuốc",
        [Pharmacist] = "Quản lý thuốc, bán hàng, thu tiền và tư vấn khách hàng",
        [Warehouse] = "Nhập, xuất và kiểm kê kho",
        [Customer] = "Mua thuốc và tra cứu đơn hàng",
    };

    private static readonly string[] Common = { "Tổng quan", "Thông báo" };

    /// <summary>Menu theo vai trò. Giao diện chỉ hiển thị các mục này; API kiểm tra quyền riêng theo từng collection.</summary>
    public static readonly Dictionary<string, string[]> Menus = new()
    {
        [Admin] = new[] { "Tổng quan", "Quản lý thuốc", "Danh mục thuốc", "Nhà cung cấp", "Khách hàng", "Nhân viên", "Bán hàng", "Hóa đơn", "Quản lý kho", "Nhập hàng", "Xuất hàng", "Kiểm kê kho", "Khuyến mãi", "Báo cáo – Thống kê", "Quản lý tài khoản", "Nhật ký hoạt động", "Chatbot tư vấn thuốc", "Chat dược sĩ", "Thông báo", "Cài đặt hệ thống", "Tài liệu bàn giao" },
        [Pharmacist] = Common.Concat(new[] { "Quản lý thuốc", "Danh mục thuốc", "Khách hàng", "Bán hàng", "Hóa đơn", "Khuyến mãi", "Chatbot tư vấn thuốc", "Chat dược sĩ" }).ToArray(),
        [Warehouse] = Common.Concat(new[] { "Quản lý thuốc", "Danh mục thuốc", "Nhà cung cấp", "Quản lý kho", "Nhập hàng", "Xuất hàng", "Kiểm kê kho", "Chatbot tư vấn thuốc" }).ToArray(),
        [Customer] = new[] { "Cửa hàng thuốc", "Giỏ hàng", "Đơn hàng & Hóa đơn" }.Concat(Common).Concat(new[] { "Chatbot tư vấn thuốc", "Chat dược sĩ" }).ToArray(),
    };

    public static readonly Dictionary<string, string> Home = Roles.All.ToDictionary(r => r, r => r == Customer ? "Cửa hàng thuốc" : "Tổng quan");

    public static bool IsValid(string? role) => role != null && All.Contains(role);
    public static string LabelOf(string role) => Labels.TryGetValue(role, out var l) ? l : role;
}

public record CollectionRule(string[] Read, string[] Write);

/// <summary>Quyền đọc/ghi của từng collection dữ liệu theo vai trò.</summary>
public static class Permissions
{
    private static string[] R(params string[] roles) => roles;

    private static readonly string[] Sales = R(Roles.Admin, Roles.Pharmacist);
    private static readonly string[] Stock = R(Roles.Admin, Roles.Warehouse);
    private static readonly string[] Bosses = R(Roles.Admin);

    public static readonly Dictionary<string, CollectionRule> Collections = new()
    {
        // Khách hàng chỉ nhận danh sách sản phẩm đang bán (đã ẩn giá nhập); đặt/hủy đơn qua /api/shop
        ["products"] = new(Roles.All, Roles.Staff),
        // Danh mục chỉ thay đổi qua /api/categories (đổi tên cập nhật cả thuốc, không xóa danh mục còn thuốc)
        ["categories"] = new(Roles.All, R()),
        // Khách hàng chỉ nhận đơn hàng của chính mình
        // Đơn hàng và phiếu trả hàng chỉ thay đổi qua API nghiệp vụ (/api/pos, /api/shop, /api/orders, /api/returns), không ghi đè cả collection
        ["orders"] = new(Sales.Append(Roles.Customer).ToArray(), R()),
        ["invoices"] = new(Sales, Sales),
        // Giao dịch ngân hàng do webhook SePay ghi, nhân viên bán hàng chỉ xem để đối chiếu
        ["bank-transactions"] = new(Sales, R()),
        ["returns"] = new(Sales, R()),
        // Khuyến mãi chỉ thay đổi qua /api/promotions (server giữ số lượt đã dùng, chặn đổi mã / xóa mã đã dùng)
        ["promotions"] = new(Sales, R()),
        ["notices"] = new(Roles.All, Roles.Staff),
        // Chat dược sĩ: khách hàng chỉ nhận tin nhắn của mình; gửi tin qua POST /api/chat/messages, không ghi đè cả collection
        ["live-chat"] = new(R(Roles.Admin, Roles.Pharmacist, Roles.Customer), R()),
        // Khách hàng chỉ nhận hồ sơ thành viên của chính mình (theo số điện thoại)
        ["pos-customers"] = new(Sales.Append(Roles.Customer).ToArray(), Sales),
        ["partners-customer"] = new(Sales, Sales),
        ["partners-employee"] = new(Bosses, Bosses),
        ["partners-supplier"] = new(Stock, Stock),
        // Tồn theo lô và chứng từ kho chỉ thay đổi qua /api/inventory (server kiểm tra rồi mới đổi tồn)
        ["inventory-stock"] = new(Stock.Append(Roles.Pharmacist).ToArray(), R()),
        ["inventory-receipts"] = new(Stock, R()),
        ["inventory-issues"] = new(Stock, R()),
        ["inventory-transfers"] = new(Stock, R()),
        ["inventory-stocktakes"] = new(Stock, R()),
        ["settings"] = new(Roles.All, Bosses),
        // Dữ liệu tra cứu cho chatbot và danh sách dược sĩ tư vấn (collection giữ tên "doctors" để khớp dữ liệu cũ và bảng Oracle)
        ["chatbot-medicines"] = new(Roles.All, Sales),
        ["doctors"] = new(Roles.All, Bosses),
    };

    /// <summary>Tên không bao giờ được trả qua API dữ liệu (tài khoản, dữ liệu cũ đã chuyển đổi).</summary>
    public static readonly HashSet<string> Reserved = new() { "users", "commerce", "pos-products", "sessions", AuthService.UsersKey, AuthService.RevokedKey };

    public static bool CanRead(string role, string collection) =>
        !Reserved.Contains(collection) &&
        (Collections.TryGetValue(collection, out var rule) ? rule.Read.Contains(role) : role == Roles.Admin);

    public static bool CanWrite(string role, string collection) =>
        !Reserved.Contains(collection) &&
        (Collections.TryGetValue(collection, out var rule) ? rule.Write.Contains(role) : role == Roles.Admin);

    public static bool CanViewAudit(string role) => role == Roles.Admin;
    public static bool CanManageAccounts(string role) => role == Roles.Admin;

    /// <summary>Chỉ Quản trị viên tạo/sửa tài khoản (mọi vai trò).</summary>
    public static bool CanManageRole(string actorRole, string targetRole) => actorRole == Roles.Admin;

    /// <summary>Bảng quyền cho giao diện "Quản lý tài khoản".</summary>
    public static object Matrix() => Roles.All.Select(role => new
    {
        role,
        label = Roles.LabelOf(role),
        menus = Roles.Menus[role],
        read = Collections.Where(c => c.Value.Read.Contains(role)).Select(c => c.Key),
        write = Collections.Where(c => c.Value.Write.Contains(role)).Select(c => c.Key),
    });
}
