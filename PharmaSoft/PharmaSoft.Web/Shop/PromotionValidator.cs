using System.Text.Json.Nodes;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

/// <summary>Kiểm tra dữ liệu chương trình khuyến mãi trước khi lưu qua PUT /api/data/promotions.</summary>
public static class PromotionValidator
{
    private static readonly string[] Types = { "Theo phần trăm", "Số tiền cố định" };
    private static readonly string[] Statuses = { "Đang hoạt động", "Tạm dừng", "Đã kết thúc" };

    /// <summary>Trả về thông báo lỗi đầu tiên, hoặc null nếu hợp lệ.</summary>
    public static string? Validate(string json)
    {
        if (JsonNode.Parse(json) is not JsonArray list) return "Dữ liệu khuyến mãi phải là danh sách.";
        var codes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in list)
        {
            var code = ShopService.Str(p, "code").Trim();
            string Err(string m) => $"Mã {code}: {m}";
            if (!System.Text.RegularExpressions.Regex.IsMatch(code, "^[A-Za-z0-9_-]{3,20}$")) return $"Mã khuyến mãi \"{code}\" chỉ gồm 3–20 chữ, số, '-' hoặc '_'.";
            if (!codes.Add(code)) return Err("bị trùng.");
            if (string.IsNullOrWhiteSpace(ShopService.Str(p, "name"))) return Err("thiếu tên chương trình.");
            var type = ShopService.Str(p, "type");
            if (!Types.Contains(type)) return Err("loại giảm giá không hợp lệ.");
            var value = ShopService.Num(p, "value");
            if (value <= 0) return Err("giá trị giảm phải lớn hơn 0.");
            if (type == "Theo phần trăm" && value > 100) return Err("giảm theo phần trăm không được vượt quá 100%.");
            if (ShopService.Num(p, "minimum") < 0 || ShopService.Num(p, "maximum") < 0) return Err("giá trị tối thiểu / tối đa không được âm.");
            if (ShopService.Num(p, "limit") < 0 || ShopService.Num(p, "used") < 0 || ShopService.Num(p, "perCustomer") < 0) return Err("số lượt không được âm.");
            var start = VnTime.ParseVnDate(ShopService.Str(p, "start"));
            var end = VnTime.ParseVnDate(ShopService.Str(p, "end"));
            if (start == null || end == null) return Err("ngày bắt đầu/kết thúc phải có dạng DD/MM/YYYY.");
            if (end < start) return Err("ngày kết thúc phải sau ngày bắt đầu.");
            if (!Statuses.Contains(ShopService.Str(p, "status"))) return Err("trạng thái không hợp lệ.");
            var applies = ShopService.Str(p, "applies");
            if (applies == PromotionEngine.SelectedProducts && (p?["productIds"] as JsonArray)?.Count is null or 0) return Err("chưa chọn thuốc được áp dụng.");
            if (applies != PromotionEngine.WholeOrder && applies != PromotionEngine.NewCustomer && applies != PromotionEngine.SelectedProducts && !applies.StartsWith(PromotionEngine.CategoryPrefix))
                return Err("phạm vi áp dụng không hợp lệ.");
        }
        return null;
    }
}
