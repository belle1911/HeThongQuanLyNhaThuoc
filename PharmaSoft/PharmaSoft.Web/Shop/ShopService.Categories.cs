using System.Text.Json.Nodes;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

public record CategorySaveRequest(string? Id, string? Name, string? Description);

/// <summary>
/// Danh mục thuốc qua API riêng:
/// - Tên bắt buộc, không trùng; mã DMxxx tự tăng theo số lớn nhất (không trùng sau khi xóa).
/// - Đổi tên thì cập nhật luôn danh mục của các thuốc và phạm vi "Danh mục ..." của khuyến mãi.
/// - Không xóa danh mục còn thuốc.
/// </summary>
public partial class ShopService
{
    public async Task<AuthResult> SaveCategoryAsync(UserAccount staff, CategorySaveRequest req)
    {
        var name = (req.Name ?? "").Trim();
        if (name.Length == 0) return AuthResult.Fail("Vui lòng nhập tên danh mục.");
        if (name.Length > 60) return AuthResult.Fail("Tên danh mục tối đa 60 ký tự.");
        await _writeLock.Lock.WaitAsync();
        try
        {
            var categories = await LoadArrayAsync("categories");
            var existing = string.IsNullOrWhiteSpace(req.Id) ? null : categories.FirstOrDefault(c => Str(c, "id") == req.Id);
            if (!string.IsNullOrWhiteSpace(req.Id) && existing == null) return AuthResult.Fail("Không tìm thấy danh mục.", 404);
            if (categories.Any(c => c != existing && Str(c, "name").Trim().Equals(name, StringComparison.OrdinalIgnoreCase)))
                return AuthResult.Fail($"Danh mục \"{name}\" đã tồn tại.", 409);
            var today = VnTime.Now.ToString("dd/MM/yyyy");
            var renamed = 0;
            if (existing != null)
            {
                var oldName = Str(existing, "name");
                existing["name"] = name;
                existing["description"] = req.Description?.Trim() ?? "";
                existing["updatedAt"] = today;
                if (oldName != name)
                {
                    var products = await LoadArrayAsync("products");
                    foreach (var p in products.Where(p => Str(p, "category") == oldName)) { p!["category"] = name; renamed++; }
                    if (renamed > 0) await SaveAsync("products", products, staff.Name);
                    var promotions = await LoadArrayAsync("promotions");
                    var promoChanged = false;
                    foreach (var p in promotions.Where(p => Str(p, "applies") == PromotionEngine.CategoryPrefix + oldName)) { p!["applies"] = PromotionEngine.CategoryPrefix + name; promoChanged = true; }
                    if (promoChanged) await SaveAsync("promotions", promotions, staff.Name);
                }
            }
            else
            {
                var next = categories.Select(c => int.TryParse(new string(Str(c, "id").Where(char.IsDigit).ToArray()), out var n) ? n : 0).DefaultIfEmpty(0).Max() + 1;
                existing = new JsonObject { ["id"] = $"DM{next:D3}", ["name"] = name, ["description"] = req.Description?.Trim() ?? "", ["status"] = "Đang sử dụng", ["updatedAt"] = today };
                categories.Add(existing);
            }
            await SaveAsync("categories", categories, staff.Name);
            return AuthResult.Success(new
            {
                message = string.IsNullOrWhiteSpace(req.Id) ? $"Đã thêm danh mục {name}." : renamed > 0 ? $"Đã cập nhật danh mục, đổi tên cho {renamed} thuốc." : "Đã cập nhật danh mục.",
                category = JsonNode.Parse(existing.ToJsonString()),
            });
        }
        finally { _writeLock.Lock.Release(); }
    }

    public async Task<AuthResult> DeleteCategoryAsync(UserAccount staff, string id)
    {
        await _writeLock.Lock.WaitAsync();
        try
        {
            var categories = await LoadArrayAsync("categories");
            var c = categories.FirstOrDefault(x => Str(x, "id") == id);
            if (c == null) return AuthResult.Fail("Không tìm thấy danh mục.", 404);
            var count = (await LoadArrayAsync("products")).Count(p => Str(p, "category") == Str(c, "name"));
            if (count > 0) return AuthResult.Fail($"Danh mục \"{Str(c, "name")}\" còn {count} thuốc. Hãy chuyển các thuốc sang danh mục khác trước khi xóa.", 409);
            categories.Remove(c);
            await SaveAsync("categories", categories, staff.Name);
            return AuthResult.Success(new { message = $"Đã xóa danh mục {Str(c, "name")}." });
        }
        finally { _writeLock.Lock.Release(); }
    }
}
