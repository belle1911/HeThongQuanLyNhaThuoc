using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Shop;

public record InventoryDocRequest(JsonObject? Document);

/// <summary>
/// Chứng từ kho xử lý trên server (nhập, xuất, điều chuyển, kiểm kê). Giao diện chỉ gửi yêu cầu; server kiểm tra rồi mới đổi tồn theo lô:
/// - Mỗi lô xác định bằng (số lô, kho); một số lô chỉ thuộc một thuốc và có một hạn dùng.
/// - Nhập hàng: số lô mới hoặc lô có sẵn cùng thuốc, cùng hạn; không nhận hàng đã hết hạn, giá âm, hạn dùng trước ngày sản xuất.
/// - Xuất / điều chuyển: đúng lô của đúng thuốc ở đúng kho, không vượt tồn; kho nguồn khác kho đích.
/// - Sau mỗi lần duyệt, tồn bán được và hạn dùng của sản phẩm được tính lại theo các lô còn hạn.
/// </summary>
public partial class ShopService
{
    private static readonly Dictionary<string, (string Collection, string Prefix, int Digits, string Label)> DocTypes = new()
    {
        ["receipts"] = ("inventory-receipts", "PN", 4, "phiếu nhập"),
        ["issues"] = ("inventory-issues", "PX", 4, "phiếu xuất"),
        ["transfers"] = ("inventory-transfers", "DC", 3, "phiếu điều chuyển"),
        ["stocktakes"] = ("inventory-stocktakes", "KK", 3, "phiên kiểm kê"),
    };
    /// <summary>Trạng thái đã xử lý xong: không sửa, không duyệt, không hủy nữa.</summary>
    private static readonly string[] FinalStatuses = { "Đã nhập kho", "Đã duyệt", "Đã hoàn tất", "Đã hủy" };
    private static readonly Regex BatchRule = new(@"^[A-Za-z0-9][A-Za-z0-9._/-]{1,29}$");

    public static bool IsInventoryType(string type) => DocTypes.ContainsKey(type);

    private static string NextDocId(JsonArray docs, string prefix, int digits)
    {
        var head = $"{prefix}-{VnTime.Now:yyMMdd}-";
        var n = docs.Select(d => Str(d, "id")).Where(id => id.StartsWith(head)).Select(id => int.TryParse(id[head.Length..], out var x) ? x : 0).DefaultIfEmpty(0).Max() + 1;
        return head + n.ToString("D" + digits);
    }

    private static JsonNode? FindProduct(JsonArray products, JsonObject doc)
    {
        var id = Str(doc, "productId");
        var name = Str(doc, "medicine").Trim();
        return products.FirstOrDefault(p => id.Length > 0 && Str(p, "id") == id)
            ?? products.FirstOrDefault(p => Str(p, "name").Trim().Equals(name, StringComparison.OrdinalIgnoreCase));
    }

    private static JsonNode? FindLot(JsonArray stock, string productId, string batch, string warehouse) =>
        stock.FirstOrDefault(l => Str(l, "id") == productId && Str(l, "batch").Equals(batch, StringComparison.OrdinalIgnoreCase) && Str(l, "warehouse") == warehouse);

    private static int Qty(JsonNode? n, string key) { var v = Num(n, key); return v == Math.Floor(v) ? (int)v : -1; }

    /// <summary>Kiểm tra và chuẩn hóa chứng từ. Trả về lỗi hoặc null.</summary>
    private static string? ValidateDoc(string type, JsonObject doc, JsonArray products, JsonArray stock, bool recordSystem = true)
    {
        var product = FindProduct(products, doc);
        if (product == null) return "Thuốc không có trong danh mục thuốc. Hãy thêm thuốc trước.";
        doc["productId"] = Str(product, "id");
        doc["medicine"] = Str(product, "name");
        var pid = Str(product, "id");
        var batch = Str(doc, "batch").Trim();
        doc["batch"] = batch;
        var warehouse = Str(doc, "warehouse").Trim();
        var quantity = Qty(doc, type == "stocktakes" ? "actual" : "quantity");

        switch (type)
        {
            case "receipts":
            {
                if (Str(doc, "supplier").Trim().Length == 0) return "Vui lòng chọn nhà cung cấp.";
                if (!BatchRule.IsMatch(batch)) return "Số lô gồm 2–30 ký tự chữ, số, '.', '-', '_' hoặc '/'.";
                if (warehouse.Length == 0) doc["warehouse"] = warehouse = "Kho trung tâm";
                if (quantity < 1) return "Số lượng nhập phải là số nguyên lớn hơn 0.";
                if (Num(doc, "price") < 0) return "Giá nhập không được âm.";
                if (PromotionValidator.DateError(Str(doc, "manufactured"), "Ngày sản xuất") is { } e1) return e1;
                if (PromotionValidator.DateError(Str(doc, "expiry"), "Hạn sử dụng") is { } e2) return e2;
                var mfg = VnTime.ParseVnDate(Str(doc, "manufactured"))!.Value; var exp = VnTime.ParseVnDate(Str(doc, "expiry"))!.Value;
                if (exp <= mfg) return "Hạn sử dụng phải sau ngày sản xuất.";
                if (mfg > VnTime.Today) return "Ngày sản xuất không được sau hôm nay.";
                if (exp < VnTime.Today) return "Lô hàng đã hết hạn, không được nhập kho.";
                // Số lô đã thuộc thuốc khác, hoặc cùng thuốc nhưng khác hạn dùng
                var other = stock.FirstOrDefault(l => Str(l, "batch").Equals(batch, StringComparison.OrdinalIgnoreCase) && Str(l, "id") != pid);
                if (other != null) return $"Số lô {batch} đang là lô của {Str(other, "name")}. Hãy kiểm tra lại số lô.";
                var same = stock.FirstOrDefault(l => Str(l, "batch").Equals(batch, StringComparison.OrdinalIgnoreCase) && Str(l, "id") == pid && Str(l, "expiry") != Str(doc, "expiry"));
                if (same != null) return $"Lô {batch} đã có với hạn dùng {Str(same, "expiry")}, khác hạn dùng của phiếu ({Str(doc, "expiry")}).";
                break;
            }
            case "issues":
            {
                if (Str(doc, "reason").Trim().Length == 0) return "Vui lòng chọn lý do xuất.";
                if (quantity < 1) return "Số lượng xuất phải là số nguyên lớn hơn 0.";
                var lot = ResolveLot(stock, pid, batch, ref warehouse);
                if (lot == null) return $"Không tìm thấy lô {batch} của {Str(product, "name")} trong kho.";
                doc["warehouse"] = warehouse;
                if (quantity > Num(lot, "quantity")) return $"Lô {batch} ở {warehouse} chỉ còn {Num(lot, "quantity")} {Str(product, "unit")}.";
                break;
            }
            case "transfers":
            {
                var source = Str(doc, "source").Trim(); var destination = Str(doc, "destination").Trim();
                if (source.Length == 0 || destination.Length == 0) return "Vui lòng chọn kho nguồn và kho đích.";
                if (source == destination) return "Kho nguồn và kho đích phải khác nhau.";
                if (quantity < 1) return "Số lượng điều chuyển phải là số nguyên lớn hơn 0.";
                var lot = FindLot(stock, pid, batch, source);
                if (lot == null) return $"Không tìm thấy lô {batch} của {Str(product, "name")} ở {source}.";
                if (quantity > Num(lot, "quantity")) return $"Lô {batch} ở {source} chỉ còn {Num(lot, "quantity")} {Str(product, "unit")}.";
                break;
            }
            case "stocktakes":
            {
                if (warehouse.Length == 0) return "Vui lòng chọn kho kiểm kê.";
                if (quantity < 0) return "Số lượng thực tế phải là số nguyên không âm.";
                doc["actual"] = quantity;
                var lots = stock.Where(l => Str(l, "id") == pid && Str(l, "warehouse") == warehouse).ToList();
                if (lots.Count == 0) return $"{Str(product, "name")} không có lô nào ở {warehouse}.";
                // Số trên hệ thống ghi lại lúc lập phiên kiểm kê; khi duyệt chỉ áp phần chênh lệch đã ghi
                if (recordSystem || doc["system"] == null) doc["system"] = lots.Sum(l => Num(l, "quantity"));
                doc["price"] = Num(lots[0], "price");
                break;
            }
        }
        return null;
    }

    /// <summary>Lô để xuất: theo (số lô, kho); không ghi kho mà số lô chỉ ở một kho thì lấy kho đó.</summary>
    private static JsonNode? ResolveLot(JsonArray stock, string pid, string batch, ref string warehouse)
    {
        if (warehouse.Length > 0) return FindLot(stock, pid, batch, warehouse);
        var matches = stock.Where(l => Str(l, "id") == pid && Str(l, "batch").Equals(batch, StringComparison.OrdinalIgnoreCase)).ToList();
        if (matches.Count != 1) return null;
        warehouse = Str(matches[0], "warehouse");
        return matches[0];
    }

    /// <summary>Tạo mới hoặc sửa chứng từ (chỉ khi chưa xử lý xong).</summary>
    public async Task<AuthResult> SaveInventoryDocAsync(UserAccount staff, string type, InventoryDocRequest req)
    {
        if (!DocTypes.TryGetValue(type, out var t)) return AuthResult.Fail("Loại chứng từ không hợp lệ.", 404);
        if (req.Document == null) return AuthResult.Fail("Thiếu dữ liệu chứng từ.");
        await _writeLock.Lock.WaitAsync();
        try
        {
            var docs = await LoadArrayAsync(t.Collection);
            var products = await LoadArrayAsync("products");
            var stock = await LoadArrayAsync("inventory-stock");
            var doc = (JsonObject)req.Document.DeepClone();
            var id = Str(doc, "id").Trim();
            var existing = id.Length > 0 ? docs.FirstOrDefault(d => Str(d, "id") == id) : null;
            if (existing != null && FinalStatuses.Contains(Str(existing, "status"))) return AuthResult.Fail($"Chứng từ {id} đã {Str(existing, "status").ToLowerInvariant()}, không sửa được.", 409);
            if (ValidateDoc(type, doc, products, stock) is { } error) return AuthResult.Fail(error);
            doc["id"] = existing != null ? id : NextDocId(docs, t.Prefix, t.Digits);
            doc["date"] = Str(doc, "date").Length > 0 && PromotionValidator.DateError(Str(doc, "date"), "Ngày") == null ? Str(doc, "date") : VnTime.Now.ToString("dd/MM/yyyy");
            doc["employee"] = existing != null ? Str(existing, "employee") : staff.Name;
            doc["status"] = type switch { "receipts" or "issues" => "Bản nháp", "transfers" => "Chờ xác nhận", _ => "Chờ duyệt" };
            if (existing != null) docs[docs.IndexOf(existing)] = doc; else docs.Insert(0, doc);
            await SaveAsync(t.Collection, docs, staff.Name);
            return AuthResult.Success(new { message = existing != null ? $"Đã cập nhật {t.Label} {Str(doc, "id")}." : $"Đã tạo {t.Label} {Str(doc, "id")}.", document = JsonNode.Parse(doc.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    public async Task<AuthResult> CancelInventoryDocAsync(UserAccount staff, string type, string id)
    {
        if (!DocTypes.TryGetValue(type, out var t)) return AuthResult.Fail("Loại chứng từ không hợp lệ.", 404);
        await _writeLock.Lock.WaitAsync();
        try
        {
            var docs = await LoadArrayAsync(t.Collection);
            var doc = docs.FirstOrDefault(d => Str(d, "id") == id);
            if (doc == null) return AuthResult.Fail("Không tìm thấy chứng từ.", 404);
            if (FinalStatuses.Contains(Str(doc, "status"))) return AuthResult.Fail($"Chứng từ đã {Str(doc, "status").ToLowerInvariant()}, không hủy được.", 409);
            doc["status"] = "Đã hủy";
            doc["decidedBy"] = staff.Name;
            await SaveAsync(t.Collection, docs, staff.Name);
            return AuthResult.Success(new { message = $"Đã hủy {t.Label} {id}." });
        }
        finally { _writeLock.Lock.Release(); }
    }

    /// <summary>Duyệt chứng từ: kiểm tra lại với tồn kho hiện tại rồi mới đổi tồn theo lô.</summary>
    public async Task<AuthResult> ApproveInventoryDocAsync(UserAccount staff, string type, string id)
    {
        if (!DocTypes.TryGetValue(type, out var t)) return AuthResult.Fail("Loại chứng từ không hợp lệ.", 404);
        await _writeLock.Lock.WaitAsync();
        try
        {
            var docs = await LoadArrayAsync(t.Collection);
            var doc = docs.FirstOrDefault(d => Str(d, "id") == id) as JsonObject;
            if (doc == null) return AuthResult.Fail("Không tìm thấy chứng từ.", 404);
            if (FinalStatuses.Contains(Str(doc, "status"))) return AuthResult.Fail($"Chứng từ đã {Str(doc, "status").ToLowerInvariant()}.", 409);
            var products = await LoadArrayAsync("products");
            var stock = await LoadArrayAsync("inventory-stock");
            if (ValidateDoc(type, doc, products, stock, recordSystem: false) is { } error) return AuthResult.Fail(error, 409);
            var product = FindProduct(products, doc)!;
            var pid = Str(product, "id");
            var batch = Str(doc, "batch");
            var qty = Num(doc, "quantity");
            string message;
            switch (type)
            {
                case "receipts":
                {
                    var warehouse = Str(doc, "warehouse");
                    var lot = FindLot(stock, pid, batch, warehouse);
                    if (lot != null) SetLotQuantity(lot, Num(lot, "quantity") + qty);
                    else
                    {
                        lot = new JsonObject
                        {
                            ["id"] = pid, ["name"] = Str(product, "name"), ["batch"] = batch, ["warehouse"] = warehouse, ["quantity"] = 0,
                            ["minimum"] = Num(product, "minimum"), ["expiry"] = Str(doc, "expiry"), ["price"] = Num(doc, "price"), ["status"] = "",
                        };
                        SetLotQuantity(lot, qty);
                        stock.Add(lot);
                    }
                    doc["status"] = "Đã nhập kho";
                    message = $"Đã nhập {qty:N0} {Str(product, "unit")} {Str(product, "name")} vào lô {batch} ({warehouse}).";
                    break;
                }
                case "issues":
                {
                    var lot = FindLot(stock, pid, batch, Str(doc, "warehouse"))!;
                    SetLotQuantity(lot, Num(lot, "quantity") - qty);
                    doc["status"] = "Đã duyệt";
                    message = $"Đã xuất {qty:N0} {Str(product, "unit")} khỏi lô {batch} ({Str(doc, "warehouse")}).";
                    break;
                }
                case "transfers":
                {
                    var source = FindLot(stock, pid, batch, Str(doc, "source"))!;
                    SetLotQuantity(source, Num(source, "quantity") - qty);
                    var target = FindLot(stock, pid, batch, Str(doc, "destination"));
                    if (target != null) SetLotQuantity(target, Num(target, "quantity") + qty);
                    else
                    {
                        target = source.DeepClone();
                        target["warehouse"] = Str(doc, "destination");
                        SetLotQuantity(target, qty);
                        stock.Add(target);
                    }
                    doc["status"] = "Đã hoàn tất";
                    message = $"Đã chuyển {qty:N0} {Str(product, "unit")} lô {batch} từ {Str(doc, "source")} sang {Str(doc, "destination")}.";
                    break;
                }
                default: // stocktakes
                {
                    ApplyStocktakeDelta(stock, pid, Str(doc, "warehouse"), Num(doc, "actual") - Num(doc, "system"));
                    doc["status"] = "Đã duyệt";
                    var diff = Num(doc, "actual") - Num(doc, "system");
                    message = $"Đã duyệt kiểm kê {Str(product, "name")} ở {Str(doc, "warehouse")}: chênh lệch {(diff > 0 ? "+" : "")}{diff:N0}.";
                    break;
                }
            }
            doc["decidedBy"] = staff.Name;
            doc["decidedAt"] = VnTime.Stamp(VnTime.Now);
            // Tồn bán được, hạn dùng, trạng thái của sản phẩm tính lại theo lô (lô hết hạn không tính vào tồn bán)
            DataMaintenance.ReconcileStock(products, stock);
            await SaveAsync("inventory-stock", stock, staff.Name);
            await SaveAsync("products", products, staff.Name);
            await SaveAsync(t.Collection, docs, staff.Name);
            return AuthResult.Success(new { message, document = JsonNode.Parse(doc.ToJsonString()) });
        }
        finally { _writeLock.Lock.Release(); }
    }

    /// <summary>Kiểm kê: tổng các lô của thuốc trong kho = số thực tế. Thiếu thì trừ lô hết hạn sớm nhất trước, thừa thì cộng vào lô hết hạn muộn nhất.</summary>
    internal static void ApplyStocktake(JsonArray stock, string productId, string warehouse, double actual)
    {
        var lots = stock.Where(l => Str(l, "id") == productId && Str(l, "warehouse") == warehouse)
            .OrderBy(l => VnTime.ParseVnDate(Str(l, "expiry")) ?? DateTime.MaxValue).ToList();
        if (lots.Count == 0) return;
        var diff = actual - lots.Sum(l => Num(l, "quantity"));
        if (diff > 0) { SetLotQuantity(lots[^1]!, Num(lots[^1], "quantity") + diff); return; }
        foreach (var lot in lots)
        {
            if (diff >= 0) break;
            var take = Math.Min(Num(lot, "quantity"), -diff);
            SetLotQuantity(lot!, Num(lot, "quantity") - take);
            diff += take;
        }
    }

    /// <summary>
    /// Duyệt kiểm kê theo chênh lệch đã ghi lúc đếm (thực tế − hệ thống lúc lập phiên), để hàng nhập / bán sau lúc đếm không bị tính sai.
    /// Thiếu thì trừ lô hết hạn sớm nhất trước (không âm), thừa thì cộng vào lô hết hạn muộn nhất.
    /// </summary>
    internal static void ApplyStocktakeDelta(JsonArray stock, string productId, string warehouse, double delta)
    {
        var lots = stock.Where(l => Str(l, "id") == productId && Str(l, "warehouse") == warehouse)
            .OrderBy(l => VnTime.ParseVnDate(Str(l, "expiry")) ?? DateTime.MaxValue).ToList();
        if (lots.Count == 0 || delta == 0) return;
        ApplyStocktake(stock, productId, warehouse, Math.Max(0, lots.Sum(l => Num(l, "quantity")) + delta));
    }
}
