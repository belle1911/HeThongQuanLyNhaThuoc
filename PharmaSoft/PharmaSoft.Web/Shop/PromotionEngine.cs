using System.Text.Json.Nodes;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

/// <summary>Khách hàng dùng để kiểm tra điều kiện mã (khách mới, số lần mỗi khách được dùng). Null = khách lẻ.</summary>
public record PromotionCustomer(string? Id, string? Phone);

/// <summary>Một dòng hàng để tính khuyến mãi: giá sau giảm giá sản phẩm (net).</summary>
public record PromotionLine(string ProductId, string Category, double UnitPrice, int Quantity, double ProductDiscountPercent)
{
    public double Net => Math.Round(UnitPrice * Quantity * (1 - ProductDiscountPercent / 100));
}

public record PromotionResult(bool Ok, string Code, double Amount, double Base, string Label, string Message);

/// <summary>
/// Quy tắc mã giảm giá — nguồn duy nhất cho POS, đặt hàng online và API kiểm tra mã:
/// - Trạng thái: Tạm dừng / Chưa bắt đầu / Đã kết thúc (hết hạn hoặc hết lượt) / Đang hoạt động.
/// - Giá trị đơn tối thiểu và tiền giảm tính trên giá đã trừ giảm giá sản phẩm (không giảm chồng trên giá gốc).
/// - Phạm vi: Toàn bộ đơn hàng | Danh mục &lt;tên&gt; | Thuốc được chọn (productIds) | Khách hàng mới (chưa có đơn nào).
/// - Giới hạn tổng lượt (limit/used) và số lần mỗi khách được dùng (perCustomer, 0 = không giới hạn).
/// - Theo phần trăm có mức giảm tối đa (maximum); số tiền cố định không vượt quá giá trị được áp dụng.
/// </summary>
public static class PromotionEngine
{
    public const string WholeOrder = "Toàn bộ đơn hàng";
    public const string NewCustomer = "Khách hàng mới";
    public const string SelectedProducts = "Thuốc được chọn";
    public const string CategoryPrefix = "Danh mục ";

    private static string Str(JsonNode? n, string k) => ShopService.Str(n, k);
    private static double Num(JsonNode? n, string k) => ShopService.Num(n, k);
    private static string Digits(string? s) => new((s ?? "").Where(char.IsDigit).ToArray());
    private static string Money(double v) => $"{v:N0} VNĐ".Replace(',', '.');

    /// <summary>Trạng thái thực tế theo ngày hôm nay và số lượt đã dùng.</summary>
    public static string StatusOf(JsonNode p)
    {
        var status = Str(p, "status");
        if (status == "Tạm dừng") return "Tạm dừng";
        var end = VnTime.ParseVnDate(Str(p, "end"));
        var start = VnTime.ParseVnDate(Str(p, "start"));
        if ((end != null && end < VnTime.Today) || (Num(p, "limit") > 0 && Num(p, "used") >= Num(p, "limit"))) return "Đã kết thúc";
        if (start != null && start > VnTime.Today) return "Chưa bắt đầu";
        return status == "Đã kết thúc" ? "Đã kết thúc" : "Đang hoạt động";
    }

    public static string LabelOf(JsonNode p)
    {
        var percent = Str(p, "type") == "Theo phần trăm";
        var label = percent ? $"Giảm {Num(p, "value")}%" : $"Giảm {Money(Num(p, "value"))}";
        if (percent && Num(p, "maximum") > 0) label += $", tối đa {Money(Num(p, "maximum"))}";
        if (Num(p, "minimum") > 0) label += $" cho đơn từ {Money(Num(p, "minimum"))}";
        return label;
    }

    private static bool Matches(JsonNode? order, PromotionCustomer customer)
    {
        if (customer.Id is { Length: > 0 } id && Str(order, "customerId") == id) return true;
        var phone = Digits(customer.Phone);
        return phone.Length >= 9 && Digits(Str(order, "phone")) == phone;
    }

    /// <summary>Các đơn còn hiệu lực (không tính đơn đã hủy) của khách hàng.</summary>
    private static IEnumerable<JsonNode?> OrdersOf(JsonArray orders, PromotionCustomer customer) =>
        orders.Where(o => Str(o, "orderStatus") != "Đã hủy" && Matches(o, customer));

    public static PromotionResult Evaluate(JsonArray promotions, string rawCode, IReadOnlyList<PromotionLine> lines, PromotionCustomer? customer, JsonArray orders)
    {
        var code = rawCode.Trim().ToUpperInvariant();
        PromotionResult Fail(string message) => new(false, code, 0, 0, "", message);
        if (code.Length == 0) return Fail("Vui lòng nhập mã khuyến mãi");
        var p = promotions.FirstOrDefault(x => Str(x, "code").ToUpperInvariant() == code);
        if (p == null) return Fail("Mã khuyến mãi không tồn tại");
        var status = StatusOf(p);
        if (status == "Tạm dừng") return Fail("Chương trình khuyến mãi đang tạm dừng");
        if (status == "Chưa bắt đầu") return Fail($"Mã chỉ áp dụng từ ngày {Str(p, "start")}");
        if (status == "Đã kết thúc") return Fail(Num(p, "limit") > 0 && Num(p, "used") >= Num(p, "limit") ? "Mã đã hết lượt sử dụng" : $"Mã đã hết hạn từ ngày {Str(p, "end")}");
        if (lines.Count == 0) return Fail("Giỏ hàng đang trống");

        var applies = Str(p, "applies");
        var perCustomer = (int)Num(p, "perCustomer");
        if (applies == NewCustomer || perCustomer > 0)
        {
            if (customer == null || (string.IsNullOrEmpty(customer.Id) && Digits(customer.Phone).Length < 9))
                return Fail(applies == NewCustomer ? "Mã dành cho khách hàng mới — vui lòng chọn khách hàng" : "Mã giới hạn số lần mỗi khách — vui lòng chọn khách hàng");
            var history = OrdersOf(orders, customer).ToList();
            if (applies == NewCustomer && history.Count > 0) return Fail("Mã chỉ dành cho khách hàng chưa từng mua hàng");
            if (perCustomer > 0 && history.Count(o => Str(o, "promotionCode").Equals(Str(p, "code"), StringComparison.OrdinalIgnoreCase)) >= perCustomer)
                return Fail(perCustomer == 1 ? "Bạn đã dùng mã này rồi" : $"Mỗi khách chỉ được dùng mã này {perCustomer} lần");
        }

        // Giá trị đơn sau giảm giá sản phẩm
        var orderNet = lines.Sum(l => l.Net);
        if (orderNet < Num(p, "minimum")) return Fail($"Đơn hàng cần tối thiểu {Money(Num(p, "minimum"))} (sau giảm giá sản phẩm), còn thiếu {Money(Num(p, "minimum") - orderNet)}");

        IEnumerable<PromotionLine> eligible = lines;
        if (applies.StartsWith(CategoryPrefix))
            eligible = lines.Where(l => l.Category == applies[CategoryPrefix.Length..]);
        else if (applies == SelectedProducts)
        {
            var ids = (p["productIds"] as JsonArray)?.Select(x => x?.ToString()).ToHashSet() ?? new HashSet<string?>();
            eligible = lines.Where(l => ids.Contains(l.ProductId));
        }
        var baseAmount = eligible.Sum(l => l.Net);
        if (baseAmount <= 0) return Fail(applies == SelectedProducts ? "Giỏ hàng chưa có thuốc thuộc chương trình này" : $"Mã chỉ áp dụng cho {applies.ToLowerInvariant()}");

        var raw = Str(p, "type") == "Theo phần trăm" ? baseAmount * Num(p, "value") / 100 : Num(p, "value");
        var capped = Str(p, "type") == "Theo phần trăm" && Num(p, "maximum") > 0 ? Math.Min(raw, Num(p, "maximum")) : raw;
        var amount = Math.Round(Math.Max(0, Math.Min(capped, baseAmount)));
        return new PromotionResult(true, Str(p, "code"), amount, baseAmount, LabelOf(p), "");
    }

    /// <summary>Thông tin công khai của mã đang hoạt động (cho khách hàng xem).</summary>
    public static object PublicView(JsonNode p, JsonArray products) => new
    {
        code = Str(p, "code"),
        name = Str(p, "name"),
        end = Str(p, "end"),
        label = LabelOf(p),
        applies = Str(p, "applies"),
        products = Str(p, "applies") == SelectedProducts
            ? ((p["productIds"] as JsonArray) ?? new JsonArray()).Select(id => products.FirstOrDefault(x => Str(x, "id") == id?.ToString()) is { } prod ? Str(prod, "name") : id?.ToString()).ToList()
            : new List<string?>(),
        perCustomer = (int)Num(p, "perCustomer"),
        remaining = Num(p, "limit") > 0 ? Math.Max(0, Num(p, "limit") - Num(p, "used")) : (double?)null,
    };
}
