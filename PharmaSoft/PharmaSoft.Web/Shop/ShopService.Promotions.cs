using System.Text.Json.Nodes;
using PharmaSoft.Web.Auth;

namespace PharmaSoft.Web.Shop;

public record PromotionSaveRequest(string? OriginalCode, JsonObject? Promotion);
public record PromotionStatusRequest(string? Status);

/// <summary>
/// Quản lý chương trình khuyến mãi qua API riêng (không ghi đè cả collection):
/// - Số lượt đã dùng ("used") luôn do server đếm khi bán hàng; dữ liệu gửi lên không thay đổi được.
/// - Mã đã có lượt dùng (hoặc đã có đơn hàng áp dụng) thì không đổi mã và không xóa được, chỉ tạm dừng.
/// - Mỗi lần lưu kiểm tra lại toàn bộ quy tắc trong PromotionValidator.
/// </summary>
public partial class ShopService
{
    private static readonly string[] PromotionFields = { "code", "name", "start", "end", "type", "value", "minimum", "maximum", "applies", "productIds", "limit", "perCustomer", "status" };

    /// <summary>Số lượt đã dùng của từng mã: lấy số lớn hơn giữa bộ đếm và số đơn còn hiệu lực đã áp dụng mã.</summary>
    private static Dictionary<string, double> UsageByCode(JsonArray promotions, JsonArray orders)
    {
        var result = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in promotions) result[Str(p, "code")] = Num(p, "used");
        foreach (var g in orders.Where(o => Str(o, "orderStatus") != "Đã hủy" && Str(o, "promotionCode").Length > 0).GroupBy(o => Str(o, "promotionCode"), StringComparer.OrdinalIgnoreCase))
            result[g.Key] = Math.Max(result.TryGetValue(g.Key, out var u) ? u : 0, g.Count());
        return result;
    }

    /// <summary>Kiểm tra đầy đủ chương trình vừa thêm/sửa (không chặn vì dữ liệu cũ của chương trình khác), rồi lưu cả danh sách.</summary>
    private async Task<AuthResult?> ValidateAndSavePromotionsAsync(JsonArray promotions, JsonNode item, JsonArray orders, string actor)
    {
        var error = PromotionValidator.Validate(new JsonArray(item.DeepClone()), UsageByCode(promotions, orders), await LoadArrayAsync("categories"), await LoadArrayAsync("products"));
        if (error != null) return AuthResult.Fail(error);
        await SaveAsync("promotions", promotions, actor);
        return null;
    }

    public async Task<AuthResult> SavePromotionAsync(UserAccount staff, PromotionSaveRequest req)
    {
        if (req.Promotion == null) return AuthResult.Fail("Thiếu thông tin khuyến mãi.");
        await _writeLock.Lock.WaitAsync();
        try
        {
            var promotions = await LoadArrayAsync("promotions");
            var orders = await LoadArrayAsync("orders");
            var usage = UsageByCode(promotions, orders);
            // Chỉ nhận các trường được phép sửa; mã chuẩn hóa chữ in hoa
            var item = new JsonObject();
            foreach (var f in PromotionFields)
                if (req.Promotion[f] is { } v) item[f] = v.DeepClone();
            var code = Str(item, "code").Trim().ToUpperInvariant();
            item["code"] = code;
            if (Str(item, "applies") != PromotionEngine.SelectedProducts) item.Remove("productIds");
            var original = req.OriginalCode?.Trim();
            JsonNode? existing = null;
            if (!string.IsNullOrEmpty(original))
            {
                existing = promotions.FirstOrDefault(p => Str(p, "code").Equals(original, StringComparison.OrdinalIgnoreCase));
                if (existing == null) return AuthResult.Fail($"Không tìm thấy mã {original}. Có thể đã bị người khác xóa.", 404);
                var usedCount = usage.TryGetValue(original, out var u) ? u : 0;
                if (!code.Equals(original, StringComparison.OrdinalIgnoreCase) && usedCount > 0)
                    return AuthResult.Fail($"Mã {original} đã có {usedCount:N0} lượt dùng nên không đổi mã được (đơn cũ và giới hạn mỗi khách dựa theo mã). Hãy tạo chương trình mới.", 409);
            }
            if (promotions.Any(p => p != existing && Str(p, "code").Equals(code, StringComparison.OrdinalIgnoreCase)))
                return AuthResult.Fail($"Mã {code} đã tồn tại.", 409);
            // Lượt đã dùng luôn lấy từ server
            item["used"] = existing != null ? Num(existing, "used") : 0;
            if (existing != null) promotions[promotions.IndexOf(existing)] = item; else promotions.Insert(0, item);
            if (await ValidateAndSavePromotionsAsync(promotions, item, orders, staff.Name) is { } failed) return failed;
            return AuthResult.Success(new { message = existing != null ? $"Đã cập nhật chương trình {code}." : $"Đã tạo chương trình {code}.", promotion = JsonNode.Parse(item.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    public async Task<AuthResult> SetPromotionStatusAsync(UserAccount staff, string code, PromotionStatusRequest req)
    {
        if (req.Status is not ("Đang hoạt động" or "Tạm dừng")) return AuthResult.Fail("Trạng thái chỉ được là Đang hoạt động hoặc Tạm dừng.");
        await _writeLock.Lock.WaitAsync();
        try
        {
            var promotions = await LoadArrayAsync("promotions");
            var p = promotions.FirstOrDefault(x => Str(x, "code").Equals(code, StringComparison.OrdinalIgnoreCase));
            if (p == null) return AuthResult.Fail($"Không tìm thấy mã {code}.", 404);
            p["status"] = req.Status;
            await SaveAsync("promotions", promotions, staff.Name);
            var effective = PromotionEngine.StatusOf(p);
            var note = req.Status == "Đang hoạt động" && effective != "Đang hoạt động" ? $" Lưu ý: mã vẫn chưa dùng được ({effective.ToLowerInvariant()})." : "";
            return AuthResult.Success(new { message = (req.Status == "Tạm dừng" ? $"Đã tạm dừng mã {Str(p, "code")}." : $"Đã kích hoạt mã {Str(p, "code")}.") + note });
        }
        finally { _writeLock.Lock.Release(); }
    }

    public async Task<AuthResult> DeletePromotionAsync(UserAccount staff, string code)
    {
        await _writeLock.Lock.WaitAsync();
        try
        {
            var promotions = await LoadArrayAsync("promotions");
            var p = promotions.FirstOrDefault(x => Str(x, "code").Equals(code, StringComparison.OrdinalIgnoreCase));
            if (p == null) return AuthResult.Fail($"Không tìm thấy mã {code}.", 404);
            var usage = UsageByCode(promotions, await LoadArrayAsync("orders"));
            var usedCount = usage.TryGetValue(code, out var u) ? u : 0;
            if (usedCount > 0) return AuthResult.Fail($"Mã {Str(p, "code")} đã có {usedCount:N0} lượt dùng nên không xóa được. Hãy tạm dừng chương trình.", 409);
            promotions.Remove(p);
            await SaveAsync("promotions", promotions, staff.Name);
            return AuthResult.Success(new { message = $"Đã xóa chương trình {Str(p, "code")}." });
        }
        finally { _writeLock.Lock.Release(); }
    }
}
