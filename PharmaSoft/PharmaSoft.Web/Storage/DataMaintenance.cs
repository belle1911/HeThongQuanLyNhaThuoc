using System.Text.Json.Nodes;
using PharmaSoft.Web.Infrastructure;
using PharmaSoft.Web.Shop;

namespace PharmaSoft.Web.Data;

/// <summary>
/// Sửa dữ liệu không nhất quán khi server khởi động:
/// - Tồn kho của sản phẩm phải bằng tổng các lô còn hạn (lô là nguồn chính, bán hàng trừ theo lô FEFO).
///   Sản phẩm còn hàng nhưng chưa có lô nào thì tạo một lô tồn đầu kỳ để không mất số lượng.
/// - Tin nhắn chat kiểu cũ (dùng chung một cuộc trò chuyện) được gắn cho khách hàng mẫu.
/// </summary>
public static class DataMaintenance
{
    /// <summary>Khách nhận các tin nhắn cũ chưa gắn khách hàng (khách hàng mẫu customer01).</summary>
    public const string LegacyChatCustomerId = "KH008642";
    public const string LegacyChatCustomerName = "Nguyễn Thị Hồng";

    public static async Task RunAsync(IDataStore store, ILogger log)
    {
        var products = Parse(await store.GetAsync("products"));
        var stock = Parse(await store.GetAsync("inventory-stock"));
        if (products != null)
        {
            stock ??= new JsonArray();
            var changes = ReconcileStock(products, stock);
            if (changes.Count > 0)
            {
                await Save(store, "inventory-stock", stock);
                await Save(store, "products", products);
                log.LogInformation("Đồng bộ tồn kho theo lô: {Changes}", string.Join("; ", changes));
            }
        }

        // Thuốc mang danh mục chưa có trong danh sách danh mục → thêm danh mục đó (tránh thuốc "mồ côi" danh mục)
        var categories = Parse(await store.GetAsync("categories"));
        if (products != null && categories != null && AddMissingCategories(products, categories) is { Count: > 0 } added)
        {
            await Save(store, "categories", categories);
            log.LogInformation("Thêm danh mục còn thiếu: {Names}", string.Join(", ", added));
        }

        var chat = Parse(await store.GetAsync("live-chat"));
        if (chat != null && AssignLegacyChat(chat) is var moved && moved > 0)
        {
            await Save(store, "live-chat", chat);
            log.LogInformation("Gắn {Count} tin nhắn cũ cho khách hàng {Customer}", moved, LegacyChatCustomerId);
        }
    }

    /// <summary>Đặt tồn sản phẩm = tổng các lô còn hạn; tạo lô tồn đầu kỳ cho sản phẩm chưa có lô. Trả về danh sách thay đổi.</summary>
    public static List<string> ReconcileStock(JsonArray products, JsonArray stock)
    {
        var changes = new List<string>();
        foreach (var product in products.OfType<JsonObject>())
        {
            var id = ShopService.Str(product, "id");
            if (id.Length == 0) continue;
            var lots = stock.OfType<JsonObject>().Where(l => ShopService.Str(l, "id") == id).ToList();
            var current = ShopService.Num(product, "stock");
            var minimum = ShopService.Num(product, "minimum");
            if (lots.Count == 0 && current > 0)
            {
                var lot = new JsonObject
                {
                    ["id"] = id, ["name"] = ShopService.Str(product, "name"), ["batch"] = $"TDK-{id}", ["warehouse"] = "Kho trung tâm",
                    ["quantity"] = current, ["minimum"] = minimum, ["expiry"] = ShopService.Str(product, "expiry"),
                    ["price"] = ShopService.Num(product, "purchase"),
                    ["status"] = ShopService.DeriveStatus(current, ShopService.Str(product, "expiry"), minimum),
                };
                stock.Add(lot);
                lots.Add(lot);
                changes.Add($"{id}: tạo lô tồn đầu kỳ {current}");
            }
            if (lots.Count > 0)
            {
                var valid = lots.Where(l => !ShopService.IsExpired(ShopService.Str(l, "expiry")) && ShopService.Num(l, "quantity") > 0).ToList();
                var sellable = valid.Sum(l => ShopService.Num(l, "quantity"));
                // Hạn dùng hiển thị của sản phẩm = lô còn hạn hết hạn sớm nhất (lô sẽ bán trước theo FEFO)
                var expiry = ShopService.Str(product, "expiry");
                var newExpiry = valid.Select(l => ShopService.Str(l, "expiry")).Where(e => VnTime.ParseVnDate(e) != null)
                    .OrderBy(e => VnTime.ParseVnDate(e)).FirstOrDefault() ?? expiry;
                if (sellable != current || newExpiry != expiry)
                {
                    product["stock"] = sellable;
                    product["expiry"] = newExpiry;
                    changes.Add(newExpiry != expiry ? $"{id}: tồn {current} → {sellable}, hạn dùng {expiry} → {newExpiry}" : $"{id}: tồn {current} → {sellable}");
                }
            }
            // Trạng thái (Còn hàng / Sắp hết / Sắp hết hạn / Đã hết hạn...) luôn tính lại theo tồn và hạn dùng hiện tại
            var status = ShopService.DeriveStatus(ShopService.Num(product, "stock"), ShopService.Str(product, "expiry"), minimum);
            if (ShopService.Str(product, "status") != status)
            {
                changes.Add($"{id}: trạng thái {ShopService.Str(product, "status")} → {status}");
                product["status"] = status;
            }
        }
        return changes;
    }

    /// <summary>Thêm vào danh sách danh mục những tên danh mục đang được thuốc dùng mà chưa có. Trả về các tên đã thêm.</summary>
    public static List<string> AddMissingCategories(JsonArray products, JsonArray categories)
    {
        var names = categories.Select(c => ShopService.Str(c, "name")).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var next = categories.Select(c => int.TryParse(new string(ShopService.Str(c, "id").Where(char.IsDigit).ToArray()), out var n) ? n : 0).DefaultIfEmpty(0).Max();
        var added = new List<string>();
        foreach (var name in products.Select(p => ShopService.Str(p, "category").Trim()).Where(n => n.Length > 0).Distinct())
        {
            if (names.Contains(name)) continue;
            categories.Add(new JsonObject { ["id"] = $"DM{++next:D3}", ["name"] = name, ["description"] = "", ["status"] = "Đang sử dụng" });
            names.Add(name);
            added.Add(name);
        }
        return added;
    }

    /// <summary>Gắn khách hàng cho các tin nhắn chưa có customerId. Trả về số tin đã gắn.</summary>
    public static int AssignLegacyChat(JsonArray messages)
    {
        var moved = 0;
        foreach (var m in messages.OfType<JsonObject>())
        {
            if (ShopService.Str(m, "customerId").Length > 0) continue;
            m["customerId"] = LegacyChatCustomerId;
            m["customerName"] = LegacyChatCustomerName;
            moved++;
        }
        return moved;
    }

    private static JsonArray? Parse(string? json) => json == null ? null : JsonNode.Parse(json) as JsonArray;

    private static async Task Save(IDataStore store, string name, JsonArray value)
    {
        var old = await store.GetAsync(name);
        var json = value.ToJsonString();
        await store.SaveAsync(name, json, "Hệ thống", AuditDiff.Compute(name, old, json, "Hệ thống"));
    }
}
