using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

/// <summary>Kiểm tra dữ liệu chương trình khuyến mãi trước khi lưu (qua /api/promotions).</summary>
public static class PromotionValidator
{
    private static readonly string[] Types = { "Theo phần trăm", "Số tiền cố định" };
    private static readonly string[] Statuses = { "Đang hoạt động", "Tạm dừng", "Đã kết thúc" };
    private static readonly Regex DateRule = new(@"^\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*$");

    /// <summary>Lỗi của ngày DD/MM/YYYY: sai định dạng hoặc ngày không tồn tại (vd 31/02). Null nếu hợp lệ.</summary>
    public static string? DateError(string? value, string label)
    {
        var m = DateRule.Match(value ?? "");
        if (!m.Success) return $"{label} phải có dạng DD/MM/YYYY.";
        int d = int.Parse(m.Groups[1].Value), mo = int.Parse(m.Groups[2].Value), y = int.Parse(m.Groups[3].Value);
        if (mo is < 1 or > 12 || d < 1 || d > DateTime.DaysInMonth(Math.Clamp(y, 1, 9999), Math.Clamp(mo, 1, 12))) return $"{label} {value!.Trim()} không tồn tại.";
        return null;
    }

    /// <summary>
    /// Kiểm tra cả danh sách khuyến mãi. <paramref name="used"/> = số lượt đã dùng thực tế theo mã (server đếm),
    /// <paramref name="categories"/>, <paramref name="products"/> để kiểm tra phạm vi áp dụng có tồn tại.
    /// Trả về thông báo lỗi đầu tiên, hoặc null nếu hợp lệ.
    /// </summary>
    public static string? Validate(JsonArray list, IReadOnlyDictionary<string, double> used, JsonArray? categories, JsonArray? products)
    {
        var codes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var categoryNames = (categories ?? new JsonArray()).Select(c => ShopService.Str(c, "name")).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var productIds = (products ?? new JsonArray()).Select(p => ShopService.Str(p, "id")).ToHashSet();
        foreach (var p in list)
        {
            var code = ShopService.Str(p, "code").Trim();
            string Err(string m) => $"Mã {code}: {m}";
            if (!Regex.IsMatch(code, "^[A-Za-z0-9_-]{3,20}$")) return $"Mã khuyến mãi \"{code}\" chỉ gồm 3–20 chữ, số, '-' hoặc '_'.";
            if (!codes.Add(code)) return Err("bị trùng.");
            var name = ShopService.Str(p, "name").Trim();
            if (name.Length == 0) return Err("thiếu tên chương trình.");
            if (name.Length > 120) return Err("tên chương trình tối đa 120 ký tự.");
            var type = ShopService.Str(p, "type");
            if (!Types.Contains(type)) return Err("loại giảm giá không hợp lệ.");
            var value = ShopService.Num(p, "value");
            var minimum = ShopService.Num(p, "minimum");
            if (value <= 0) return Err("giá trị giảm phải lớn hơn 0.");
            if (type == "Theo phần trăm" && value > 100) return Err("giảm theo phần trăm không được vượt quá 100%.");
            if (minimum < 0 || ShopService.Num(p, "maximum") < 0) return Err("giá trị tối thiểu / tối đa không được âm.");
            // Giảm số tiền cố định phải có đơn tối thiểu không nhỏ hơn số tiền giảm, tránh đơn bị giảm về 0 đồng
            if (type == "Số tiền cố định" && minimum < value) return Err($"giảm cố định {ShopService.Money(value)} cần giá trị đơn tối thiểu từ {ShopService.Money(value)} trở lên.");
            var limit = ShopService.Num(p, "limit");
            if (limit < 0 || ShopService.Num(p, "perCustomer") < 0) return Err("số lượt không được âm.");
            var usedCount = used.TryGetValue(code, out var u) ? u : 0;
            if (limit > 0 && limit < usedCount) return Err($"giới hạn lượt không được nhỏ hơn số lượt đã dùng ({usedCount:N0}).");
            if (DateError(ShopService.Str(p, "start"), "Ngày bắt đầu") is { } startError) return Err(startError);
            if (DateError(ShopService.Str(p, "end"), "Ngày kết thúc") is { } endError) return Err(endError);
            if (VnTime.ParseVnDate(ShopService.Str(p, "end")) < VnTime.ParseVnDate(ShopService.Str(p, "start"))) return Err("ngày kết thúc phải sau ngày bắt đầu.");
            if (!Statuses.Contains(ShopService.Str(p, "status"))) return Err("trạng thái không hợp lệ.");
            var applies = ShopService.Str(p, "applies");
            if (applies == PromotionEngine.SelectedProducts)
            {
                var ids = (p?["productIds"] as JsonArray)?.Select(x => x?.ToString() ?? "").ToList() ?? new();
                if (ids.Count == 0) return Err("chưa chọn thuốc được áp dụng.");
                if (products != null && ids.FirstOrDefault(id => !productIds.Contains(id)) is { } missing) return Err($"thuốc {missing} không có trong danh mục thuốc.");
            }
            else if (applies.StartsWith(PromotionEngine.CategoryPrefix))
            {
                var category = applies[PromotionEngine.CategoryPrefix.Length..];
                if (categories != null && !categoryNames.Contains(category)) return Err($"danh mục \"{category}\" không tồn tại.");
            }
            else if (applies != PromotionEngine.WholeOrder && applies != PromotionEngine.NewCustomer) return Err("phạm vi áp dụng không hợp lệ.");
        }
        return null;
    }
}
