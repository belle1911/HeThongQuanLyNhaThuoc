using System.Text.Json.Nodes;

namespace PharmaSoft.Web.Shop;

/// <summary>
/// Kiểm tra danh sách thuốc trước khi lưu qua PUT /api/data/products:
/// - Tồn kho, hạn dùng, trạng thái do server tính theo lô: giữ nguyên giá trị trên server, không nhận từ giao diện (thuốc mới = 0, "Chưa có lô").
/// - Tên bắt buộc; giá bán &gt; 0; giá nhập, tồn tối thiểu, giảm giá hợp lệ; mã thuốc và mã vạch không trùng; danh mục phải tồn tại.
/// - Thuốc đã có lô, đơn hàng, hóa đơn hoặc phiếu trả thì không được xóa hay đổi mã (chỉ ngừng kinh doanh).
/// </summary>
public static class CatalogGuard
{
    private static string Str(JsonNode? n, string k) => ShopService.Str(n, k);
    private static double Num(JsonNode? n, string k) => ShopService.Num(n, k);
    private static JsonArray Arr(string? json) => (json == null ? null : JsonNode.Parse(json) as JsonArray) ?? new JsonArray();

    /// <summary>Mã các thuốc đã phát sinh giao dịch (lô có hàng, đơn hàng, hóa đơn cũ, phiếu trả).</summary>
    public static HashSet<string> UsedProductIds(JsonArray stock, JsonArray orders, JsonArray invoices, JsonArray returns)
    {
        var used = new HashSet<string>();
        foreach (var l in stock) if (Num(l, "quantity") > 0) used.Add(Str(l, "id"));
        foreach (var o in orders) foreach (var i in o?["items"] as JsonArray ?? new JsonArray()) used.Add(Str(i, "productId"));
        foreach (var inv in invoices) foreach (var i in inv?["items"] as JsonArray ?? new JsonArray()) used.Add(Str(i, "id"));
        foreach (var r in returns) if (Str(r, "productId").Length > 0) used.Add(Str(r, "productId"));
        return used;
    }

    public static (string? Error, string Json) ApplyProducts(string? oldJson, string newJson, string? stock, string? orders, string? invoices, string? returns, string? categories)
    {
        if (JsonNode.Parse(newJson) is not JsonArray list) return ("Danh sách thuốc phải là mảng.", newJson);
        var old = Arr(oldJson).OfType<JsonObject>().ToDictionary(p => Str(p, "id"), p => p);
        var categoryNames = Arr(categories).Select(c => Str(c, "name")).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var barcodes = new HashSet<string>();
        foreach (var p in list.OfType<JsonObject>())
        {
            var id = Str(p, "id").Trim();
            var name = Str(p, "name").Trim();
            string Err(string m) => $"Thuốc {(name.Length > 0 ? name : id)}: {m}";
            if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[A-Za-z0-9_-]{2,30}$")) return (Err("mã thuốc chỉ gồm 2–30 chữ, số, '-' hoặc '_'."), newJson);
            if (!ids.Add(id)) return ($"Mã thuốc {id} bị trùng.", newJson);
            if (name.Length == 0) return (Err("thiếu tên thuốc."), newJson);
            var barcode = Str(p, "barcode").Trim();
            if (barcode.Length > 0 && !barcodes.Add(barcode)) return ($"Mã vạch {barcode} bị trùng giữa hai thuốc.", newJson);
            if (!(Num(p, "price") > 0)) return (Err("giá bán phải lớn hơn 0."), newJson);
            if (Num(p, "purchase") < 0) return (Err("giá nhập không được âm."), newJson);
            if (Num(p, "minimum") < 0) return (Err("tồn tối thiểu không được âm."), newJson);
            if (Num(p, "discount") is < 0 or > 90) return (Err("giảm giá sản phẩm phải từ 0 đến 90%."), newJson);
            var category = Str(p, "category");
            var categoryChanged = !old.TryGetValue(id, out var before) || Str(before, "category") != category;
            if (categoryChanged && categoryNames.Count > 0 && !categoryNames.Contains(category)) return (Err($"danh mục \"{category}\" không tồn tại."), newJson);
            // Tồn, hạn dùng, trạng thái do server quản lý theo lô
            if (before != null)
            {
                p["stock"] = Num(before, "stock");
                p["expiry"] = Str(before, "expiry");
                p["status"] = Str(before, "status");
            }
            else
            {
                p["stock"] = 0;
                p["expiry"] = "Chưa có lô";
                p["status"] = "Chưa nhập kho";
            }
        }
        var used = UsedProductIds(Arr(stock), Arr(orders), Arr(invoices), Arr(returns));
        foreach (var (id, before) in old)
            if (!ids.Contains(id) && used.Contains(id))
                return ($"Thuốc {Str(before, "name")} ({id}) đã có giao dịch nên không xóa hay đổi mã được. Hãy chuyển sang Ngừng kinh doanh.", newJson);
        return (null, list.ToJsonString());
    }
}
