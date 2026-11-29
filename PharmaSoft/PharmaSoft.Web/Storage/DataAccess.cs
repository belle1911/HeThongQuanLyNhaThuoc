using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using PharmaSoft.Web.Auth;

namespace PharmaSoft.Web.Data;

/// <summary>Khóa ghi dùng chung giữa API dữ liệu và API đặt hàng, tránh hai yêu cầu ghi đè lên nhau.</summary>
public class DataWriteLock
{
    public SemaphoreSlim Lock { get; } = new(1, 1);
}

/// <summary>Phiên bản của một collection = mã băm nội dung. Dùng để phát hiện ghi đè dữ liệu cũ (HTTP 409).</summary>
public static class DataVersion
{
    public static string Of(string? json) =>
        json == null ? "0" : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(json)))[..16].ToLowerInvariant();
}

/// <summary>Lọc dữ liệu theo người xem: khách hàng chỉ thấy phần của mình.</summary>
public static class CollectionView
{
    private static string Digits(string? s) => new((s ?? "").Where(char.IsDigit).ToArray());

    public static string Filter(string collection, string json, UserAccount user)
    {
        if (user.Role != Roles.Customer) return json;
        if (JsonNode.Parse(json) is not JsonArray list) return json;
        var phone = Digits(user.Phone);
        IEnumerable<JsonNode?> rows = collection switch
        {
            // Ẩn sản phẩm ngừng bán và giá nhập
            "products" => list.Where(p => (p?["listed"] is not JsonValue v || !v.TryGetValue<bool>(out var listed) || listed) && p?["discontinued"]?.ToString() != "true")
                              .Select(p => { var c = p!.DeepClone(); c.AsObject().Remove("purchase"); return c; }),
            "orders" => list.Where(o => o?["customerId"]?.ToString() == user.Id || (phone.Length > 0 && Digits(o?["phone"]?.ToString()) == phone)),
            "pos-customers" => list.Where(c => phone.Length > 0 && Digits(c?["phone"]?.ToString()) == phone),
            // Thông báo riêng của khách hàng hoặc thông báo chung cho mọi người
            "notices" => list.Where(n => n?["customerId"]?.ToString() == user.Id || n?["audience"]?.ToString() == "all"),
            // Chat dược sĩ: chỉ cuộc trò chuyện của chính khách hàng
            "live-chat" => list.Where(m => m?["customerId"]?.ToString() == user.Id),
            _ => list,
        };
        return new JsonArray(rows.Select(r => r is JsonNode n && n.Parent != null ? n.DeepClone() : r).ToArray()).ToJsonString();
    }
}

/// <summary>Nạp dữ liệu mẫu ban đầu từ thư mục Seed khi collection chưa có dữ liệu, và chuyển đổi dữ liệu kiểu cũ.</summary>
public static class Seeder
{
    public static async Task RunAsync(IDataStore store, string seedDir, ILogger log)
    {
        // Dữ liệu cũ: sản phẩm + giỏ hàng + đơn hàng gộp chung trong "commerce" -> tách thành "products" và "orders"
        if (await store.GetAsync("commerce") is { } commerce && JsonNode.Parse(commerce) is JsonObject old)
        {
            foreach (var (from, to) in new[] { ("products", "products"), ("orders", "orders") })
                if (old[from] is JsonArray arr && await store.GetAsync(to) == null)
                {
                    var json = arr.ToJsonString();
                    await store.SaveAsync(to, json, "Hệ thống", AuditDiff.Compute(to, null, json, "Hệ thống"));
                }
            await store.DeleteAsync("commerce");
            log.LogInformation("Đã tách dữ liệu cũ 'commerce' thành 'products' và 'orders'");
        }
        // Danh sách thuốc riêng của POS đã gộp vào "products"
        if (await store.GetAsync("pos-products") != null) await store.DeleteAsync("pos-products");

        if (!Directory.Exists(seedDir)) return;
        foreach (var file in Directory.EnumerateFiles(seedDir, "*.json"))
        {
            var name = Path.GetFileNameWithoutExtension(file);
            if (name == "users" || Permissions.Reserved.Contains(name)) continue;
            if (await store.GetAsync(name) != null) continue;
            var json = await File.ReadAllTextAsync(file, Encoding.UTF8);
            await store.SaveAsync(name, json, "Hệ thống", AuditDiff.Compute(name, null, json, "Hệ thống"));
            log.LogInformation("Nạp dữ liệu mẫu: {Name}", name);
        }
    }
}
