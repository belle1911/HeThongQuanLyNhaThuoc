namespace PharmaSoft.Web.Auth;

/// <summary>Các vai trò trong hệ thống, nhãn hiển thị và menu được phép truy cập.</summary>
public static class Roles
{
    public const string Admin = "admin";
    public const string Manager = "manager";
    public const string Pharmacist = "pharmacist";
    public const string Cashier = "cashier";
    public const string Warehouse = "warehouse";
    public const string Doctor = "doctor";
    public const string Customer = "customer";

    public static readonly string[] All = { Admin, Manager, Pharmacist, Cashier, Warehouse, Doctor, Customer };
    public static readonly string[] Staff = { Admin, Manager, Pharmacist, Cashier, Warehouse, Doctor };

    public static readonly Dictionary<string, string> Labels = new()
    {
        [Admin] = "Quản trị viên",
        [Manager] = "Quản lý cửa hàng",
        [Pharmacist] = "Dược sĩ",
        [Cashier] = "Thu ngân",
        [Warehouse] = "Nhân viên kho",
        [Doctor] = "Bác sĩ",
        [Customer] = "Khách hàng",
    };

    public static readonly Dictionary<string, string> Descriptions = new()
    {
        [Admin] = "Toàn quyền quản trị hệ thống",
        [Manager] = "Điều hành hoạt động nhà thuốc",
        [Pharmacist] = "Quản lý thuốc và tư vấn tại quầy",
        [Cashier] = "Bán hàng và thanh toán",
        [Warehouse] = "Nhập, xuất và kiểm kê kho",
        [Doctor] = "Tư vấn chuyên môn cho khách hàng",
        [Customer] = "Mua thuốc và tra cứu đơn hàng",
    };

    private static readonly string[] Common = { "Tổng quan", "Thông báo" };

    /// <summary>Menu theo vai trò. Giao diện chỉ hiển thị các mục này; API kiểm tra quyền riêng theo từng collection.</summary>
    public static readonly Dictionary<string, string[]> Menus = new()
    {
        [Admin] = new[] { "Tổng quan", "Quản lý thuốc", "Danh mục thuốc", "Nhà cung cấp", "Khách hàng", "Nhân viên", "Bán hàng", "Hóa đơn", "Quản lý kho", "Nhập hàng", "Xuất hàng", "Kiểm kê kho", "Khuyến mãi", "Báo cáo – Thống kê", "Quản lý tài khoản", "Nhật ký hoạt động", "Chatbot tư vấn thuốc", "Chat bác sĩ", "Thông báo", "Cài đặt hệ thống", "Tài liệu bàn giao" },
        [Manager] = new[] { "Tổng quan", "Quản lý thuốc", "Danh mục thuốc", "Nhà cung cấp", "Khách hàng", "Nhân viên", "Bán hàng", "Hóa đơn", "Quản lý kho", "Nhập hàng", "Xuất hàng", "Kiểm kê kho", "Khuyến mãi", "Báo cáo – Thống kê", "Quản lý tài khoản", "Nhật ký hoạt động", "Chatbot tư vấn thuốc", "Chat bác sĩ", "Thông báo", "Cài đặt hệ thống" },
        [Pharmacist] = Common.Concat(new[] { "Quản lý thuốc", "Danh mục thuốc", "Khách hàng", "Bán hàng", "Hóa đơn", "Chatbot tư vấn thuốc", "Chat bác sĩ" }).ToArray(),
        [Cashier] = Common.Concat(new[] { "Khách hàng", "Bán hàng", "Hóa đơn", "Khuyến mãi", "Chatbot tư vấn thuốc", "Chat bác sĩ" }).ToArray(),
        [Warehouse] = Common.Concat(new[] { "Quản lý thuốc", "Danh mục thuốc", "Nhà cung cấp", "Quản lý kho", "Nhập hàng", "Xuất hàng", "Kiểm kê kho", "Chatbot tư vấn thuốc", "Chat bác sĩ" }).ToArray(),
        [Doctor] = Common.Concat(new[] { "Chatbot tư vấn thuốc", "Chat bác sĩ" }).ToArray(),
        [Customer] = new[] { "Cửa hàng thuốc", "Giỏ hàng", "Đơn hàng & Hóa đơn" }.Concat(Common).Concat(new[] { "Chatbot tư vấn thuốc", "Chat bác sĩ" }).ToArray(),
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

    private static readonly string[] Sales = R(Roles.Admin, Roles.Manager, Roles.Pharmacist, Roles.Cashier);
    private static readonly string[] Stock = R(Roles.Admin, Roles.Manager, Roles.Warehouse);
    private static readonly string[] Bosses = R(Roles.Admin, Roles.Manager);

    public static readonly Dictionary<string, CollectionRule> Collections = new()
    {
        // Khách hàng chỉ nhận danh sách sản phẩm đang bán (đã ẩn giá nhập); đặt/hủy đơn qua /api/shop
        ["products"] = new(Roles.All, R(Roles.Admin, Roles.Manager, Roles.Pharmacist, Roles.Cashier, Roles.Warehouse)),
        ["categories"] = new(Roles.All, R(Roles.Admin, Roles.Manager, Roles.Pharmacist, Roles.Warehouse)),
        // Khách hàng chỉ nhận đơn hàng của chính mình
        ["orders"] = new(Sales.Append(Roles.Customer).ToArray(), Sales),
        ["invoices"] = new(Sales, Sales),
        ["returns"] = new(Sales, Sales),
        ["promotions"] = new(Sales, R(Roles.Admin, Roles.Manager, Roles.Cashier, Roles.Pharmacist)),
        ["notices"] = new(Roles.All, Roles.Staff),
        ["live-chat"] = new(Roles.All, Roles.All),
        // Khách hàng chỉ nhận hồ sơ thành viên của chính mình (theo số điện thoại)
        ["pos-customers"] = new(Sales.Append(Roles.Customer).ToArray(), Sales),
        ["partners-customer"] = new(Sales, Sales),
        ["partners-employee"] = new(Bosses, Bosses),
        ["partners-supplier"] = new(Stock, Stock),
        ["inventory-stock"] = new(Stock.Append(Roles.Pharmacist).ToArray(), Stock),
        ["inventory-receipts"] = new(Stock, Stock),
        ["inventory-issues"] = new(Stock, Stock),
        ["inventory-transfers"] = new(Stock, Stock),
        ["inventory-stocktakes"] = new(Stock, Stock),
        ["settings"] = new(Roles.All, Bosses),
        // Dữ liệu tra cứu cho chatbot và danh sách bác sĩ tư vấn
        ["chatbot-medicines"] = new(Roles.All, R(Roles.Admin, Roles.Manager, Roles.Pharmacist)),
        ["doctors"] = new(Roles.All, Bosses),
    };

    /// <summary>Tên không bao giờ được trả qua API dữ liệu (tài khoản, dữ liệu cũ đã chuyển đổi).</summary>
    public static readonly HashSet<string> Reserved = new() { "users", "commerce", "pos-products", "sessions" };

    public static bool CanRead(string role, string collection) =>
        !Reserved.Contains(collection) &&
        (Collections.TryGetValue(collection, out var rule) ? rule.Read.Contains(role) : role == Roles.Admin);

    public static bool CanWrite(string role, string collection) =>
        !Reserved.Contains(collection) &&
        (Collections.TryGetValue(collection, out var rule) ? rule.Write.Contains(role) : role == Roles.Admin);

    public static bool CanViewAudit(string role) => role is Roles.Admin or Roles.Manager;
    public static bool CanManageAccounts(string role) => role is Roles.Admin or Roles.Manager;

    /// <summary>Quản trị viên quản lý mọi tài khoản; quản lý cửa hàng không được tạo/sửa tài khoản quản trị hoặc quản lý.</summary>
    public static bool CanManageRole(string actorRole, string targetRole) =>
        actorRole == Roles.Admin || (actorRole == Roles.Manager && targetRole is not (Roles.Admin or Roles.Manager));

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
