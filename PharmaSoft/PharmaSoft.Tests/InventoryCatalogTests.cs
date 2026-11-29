using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Shop;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Kiểm tra chứng từ kho, danh mục và bảo vệ dữ liệu thuốc trên dữ liệu mẫu (kho JSON tạm).</summary>
public class InventoryCatalogTests : IAsyncLifetime
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "pharmasoft-inv-" + Guid.NewGuid().ToString("N"));
    private JsonFileStore _store = null!;
    private ShopService _shop = null!;
    private static readonly UserAccount Keeper = new() { Id = "TK005", Username = "warehouse01", Name = "Vũ Đức Long", Role = Roles.Warehouse };

    private static string SeedDir([System.Runtime.CompilerServices.CallerFilePath] string thisFile = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(thisFile)!, "..", "PharmaSoft.Web", "Seed"));

    public async Task InitializeAsync()
    {
        Directory.CreateDirectory(_dir);
        _store = new JsonFileStore(_dir);
        await _store.InitAsync();
        await Seeder.RunAsync(_store, SeedDir(), NullLogger.Instance);
        await DataMaintenance.RunAsync(_store, NullLogger.Instance);
        _shop = new ShopService(_store, new DataWriteLock());
    }

    public Task DisposeAsync() { try { Directory.Delete(_dir, true); } catch { } return Task.CompletedTask; }

    private async Task<JsonArray> Load(string name) => JsonNode.Parse((await _store.GetAsync(name))!)!.AsArray();
    private static JsonNode Data(AuthResult r) => JsonNode.Parse(JsonSerializer.Serialize(r.Data))!;
    private async Task<JsonNode?> Lot(string batch, string warehouse) =>
        (await Load("inventory-stock")).FirstOrDefault(l => ShopService.Str(l, "batch") == batch && ShopService.Str(l, "warehouse") == warehouse);
    private async Task<JsonNode> Product(string id) => (await Load("products")).First(p => ShopService.Str(p, "id") == id)!;
    private static string In(int days) => DateTime.Today.AddDays(days).ToString("dd/MM/yyyy");

    private async Task<AuthResult> Save(string type, object doc) =>
        await _shop.SaveInventoryDocAsync(Keeper, type, new InventoryDocRequest(JsonNode.Parse(JsonSerializer.Serialize(doc))!.AsObject()));

    private async Task<string> SaveAndApprove(string type, object doc)
    {
        var saved = await Save(type, doc);
        Assert.True(saved.Ok, saved.Error);
        var id = ShopService.Str(Data(saved)["document"], "id");
        var approved = await _shop.ApproveInventoryDocAsync(Keeper, type, id);
        Assert.True(approved.Ok, approved.Error);
        return id;
    }

    private static object Receipt(string batch, string expiry, int qty = 10, double price = 35000, string mfg = "01/11/2026", string productId = "MED-0001") =>
        new { productId, supplier = "Công ty CP Dược Hậu Giang", warehouse = "Kho trung tâm", batch, manufactured = mfg, expiry, price, quantity = qty };

    [Fact]
    public async Task Receipt_NewBatch_CreatesLotWithItsExpiry_AndUpdatesProduct()
    {
        var before = ShopService.Num(await Product("MED-0001"), "stock");
        var id = await SaveAndApprove("receipts", Receipt("LO-NEW-01", In(700), 40));
        var lot = await Lot("LO-NEW-01", "Kho trung tâm");
        Assert.NotNull(lot);
        Assert.Equal(40, ShopService.Num(lot, "quantity"));
        Assert.Equal(In(700), ShopService.Str(lot, "expiry"));
        Assert.Equal(before + 40, ShopService.Num(await Product("MED-0001"), "stock"));
        // Duyệt lần 2 hoặc hủy chứng từ đã nhập kho đều bị chặn
        Assert.False((await _shop.ApproveInventoryDocAsync(Keeper, "receipts", id)).Ok);
        Assert.False((await _shop.CancelInventoryDocAsync(Keeper, "receipts", id)).Ok);
    }

    [Theory]
    [InlineData("01/01/2020", 35000, "01/01/2018", "hết hạn")]
    [InlineData("+700", -5000, "01/11/2026", "không được âm")]
    [InlineData("31/02/2027", 35000, "01/11/2026", "không tồn tại")]
    [InlineData("01/10/2026", 35000, "01/11/2026", "sau ngày sản xuất")]
    public async Task Receipt_InvalidData_Rejected(string expiry, double price, string mfg, string message)
    {
        var r = await Save("receipts", Receipt("LO-BAD-01", expiry == "+700" ? In(700) : expiry, 5, price, mfg));
        Assert.False(r.Ok);
        Assert.Contains(message, r.Error);
    }

    [Fact]
    public async Task Receipt_BatchOfOtherProduct_OrDifferentExpiry_Rejected()
    {
        var other = await Save("receipts", Receipt("AUG-2410-08", "22/01/2028"));
        Assert.False(other.Ok);
        Assert.Contains("Augmentin", other.Error);
        var diffExpiry = await Save("receipts", Receipt("LO-2405A18", "01/01/2030"));
        Assert.False(diffExpiry.Ok);
        Assert.Contains("hạn dùng", diffExpiry.Error);
        // Cùng lô, cùng hạn thì gộp vào lô có sẵn
        var lot0 = ShopService.Num(await Lot("LO-2405A18", "Kho trung tâm"), "quantity");
        await SaveAndApprove("receipts", Receipt("LO-2405A18", "18/09/2027", 6));
        Assert.Equal(lot0 + 6, ShopService.Num(await Lot("LO-2405A18", "Kho trung tâm"), "quantity"));
    }

    [Fact]
    public async Task Issue_OnlyTouchesLotInChosenWarehouse()
    {
        await SaveAndApprove("transfers", new { productId = "MED-0001", source = "Kho trung tâm", destination = "Kho chi nhánh 03", batch = "LO-2405A18", quantity = 10 });
        var central = ShopService.Num(await Lot("LO-2405A18", "Kho trung tâm"), "quantity");
        var branch = ShopService.Num(await Lot("LO-2405A18", "Kho chi nhánh 03"), "quantity");
        Assert.Equal(10, branch);
        var stock0 = ShopService.Num(await Product("MED-0001"), "stock");
        await SaveAndApprove("issues", new { productId = "MED-0001", reason = "Hàng hư hỏng", batch = "LO-2405A18", warehouse = "Kho trung tâm", quantity = 5 });
        Assert.Equal(central - 5, ShopService.Num(await Lot("LO-2405A18", "Kho trung tâm"), "quantity"));
        Assert.Equal(10, ShopService.Num(await Lot("LO-2405A18", "Kho chi nhánh 03"), "quantity"));
        Assert.Equal(stock0 - 5, ShopService.Num(await Product("MED-0001"), "stock"));
    }

    [Fact]
    public async Task Issue_OtherProductsBatch_OrTooMany_Rejected()
    {
        var wrong = await Save("issues", new { productId = "MED-0004", reason = "Hàng hư hỏng", batch = "OR-2406-25", warehouse = "Kho trung tâm", quantity = 3 });
        Assert.False(wrong.Ok);
        var tooMany = await Save("issues", new { productId = "MED-0004", reason = "Hàng hư hỏng", batch = "SM-2308-06", warehouse = "Kho trung tâm", quantity = 999 });
        Assert.False(tooMany.Ok);
        Assert.Contains("chỉ còn", tooMany.Error);
    }

    [Fact]
    public async Task Issue_ExpiredLot_DoesNotReduceSellableStock()
    {
        // Thêm một lô còn hạn cho Decolgen (đang chỉ có lô hết hạn 24 hộp ở Kho cách ly)
        await SaveAndApprove("receipts", Receipt("DC-NEW-01", In(400), 30, productId: "MED-0008"));
        Assert.Equal(30, ShopService.Num(await Product("MED-0008"), "stock"));
        await SaveAndApprove("issues", new { productId = "MED-0008", reason = "Hủy hàng hết hạn", batch = "DC-2304-04", warehouse = "Kho cách ly", quantity = 24 });
        Assert.Equal(0, ShopService.Num(await Lot("DC-2304-04", "Kho cách ly"), "quantity"));
        Assert.Equal(30, ShopService.Num(await Product("MED-0008"), "stock"));     // tồn bán được không bị trừ oan
    }

    [Fact]
    public async Task Transfer_SameWarehouse_Rejected()
    {
        var r = await Save("transfers", new { productId = "MED-0003", source = "Kho trung tâm", destination = "Kho trung tâm", batch = "VC-2501-12", quantity = 20 });
        Assert.False(r.Ok);
        Assert.Contains("khác nhau", r.Error);
        Assert.Equal(164, ShopService.Num(await Lot("VC-2501-12", "Kho trung tâm"), "quantity"));
    }

    [Fact]
    public async Task Stocktake_MultiLot_DeductsEarliestExpiryFirst()
    {
        await SaveAndApprove("stocktakes", new { productId = "MED-0001", warehouse = "Kho trung tâm", actual = 220 });
        Assert.Equal(122, ShopService.Num(await Lot("LO-2405A18", "Kho trung tâm"), "quantity"));
        Assert.Equal(98, ShopService.Num(await Lot("LO-2408B06", "Kho trung tâm"), "quantity"));
    }

    [Fact]
    public async Task Stocktake_AppliesRecordedDifference_EvenIfStockChangedAfterCounting()
    {
        // Đếm: hệ thống 224, thực tế 220 (thiếu 4). Sau đó nhập thêm 40 hộp lô mới rồi mới duyệt → chỉ trừ 4
        var saved = await Save("stocktakes", new { productId = "MED-0001", warehouse = "Kho trung tâm", actual = 220 });
        var id = ShopService.Str(Data(saved)["document"], "id");
        Assert.Equal(224, ShopService.Num(Data(saved)["document"], "system"));
        await SaveAndApprove("receipts", Receipt("LO-NEW-02", In(600), 40));
        Assert.True((await _shop.ApproveInventoryDocAsync(Keeper, "stocktakes", id)).Ok);
        var total = (await Load("inventory-stock")).Where(l => ShopService.Str(l, "id") == "MED-0001" && ShopService.Str(l, "warehouse") == "Kho trung tâm").Sum(l => ShopService.Num(l, "quantity"));
        Assert.Equal(224 + 40 - 4, total);
    }

    [Fact]
    public async Task Category_Rename_CascadesToProductsAndPromotions_DeleteBlockedWhileUsed()
    {
        var cats = await Load("categories");
        var vitamin = cats.First(c => ShopService.Str(c, "name") == "Vitamin & khoáng chất")!;
        var r = await _shop.SaveCategoryAsync(Keeper, new CategorySaveRequest(ShopService.Str(vitamin, "id"), "Vitamin – Khoáng chất", ""));
        Assert.True(r.Ok, r.Error);
        Assert.Equal("Vitamin – Khoáng chất", ShopService.Str(await Product("MED-0003"), "category"));
        var promo = (await Load("promotions")).First(p => ShopService.Str(p, "code") == "VITAMIN20");
        Assert.Equal("Danh mục Vitamin – Khoáng chất", ShopService.Str(promo, "applies"));

        Assert.False((await _shop.DeleteCategoryAsync(Keeper, ShopService.Str(vitamin, "id"))).Ok);
        Assert.False((await _shop.SaveCategoryAsync(Keeper, new CategorySaveRequest(null, "kháng sinh", ""))).Ok);   // trùng tên
        // Mã mới không trùng sau khi xóa
        var add = await _shop.SaveCategoryAsync(Keeper, new CategorySaveRequest(null, "Mẹ & Bé", ""));
        var ids = (await Load("categories")).Select(c => ShopService.Str(c, "id")).ToList();
        Assert.Equal(ids.Count, ids.Distinct().Count());
        Assert.True(add.Ok);
    }

    [Fact]
    public async Task SeedCategories_CoverAllProducts()
    {
        var names = (await Load("categories")).Select(c => ShopService.Str(c, "name")).ToHashSet();
        Assert.All(await Load("products"), p => Assert.Contains(ShopService.Str(p, "category"), names));
    }

    [Fact]
    public async Task ProductGuard_KeepsServerStock_BlocksDeletingOrRenamingUsedProduct()
    {
        var old = (await _store.GetAsync("products"))!;
        string? Get(string n) => _store.GetAsync(n).Result;
        var list = JsonNode.Parse(old)!.AsArray();
        // Giao diện gửi tồn kho sai → server giữ tồn theo lô
        list.First(p => ShopService.Str(p, "id") == "MED-0004")!["stock"] = 9999;
        var (e1, json) = CatalogGuard.ApplyProducts(old, list.ToJsonString(), Get("inventory-stock"), Get("orders"), Get("invoices"), Get("returns"), Get("categories"));
        Assert.Null(e1);
        Assert.Equal(8, ShopService.Num(JsonNode.Parse(json)!.AsArray().First(p => ShopService.Str(p, "id") == "MED-0004"), "stock"));
        // Đổi mã thuốc đã có lô
        list.First(p => ShopService.Str(p, "id") == "MED-0004")!["id"] = "MED-0099";
        var (e2, _) = CatalogGuard.ApplyProducts(old, list.ToJsonString(), Get("inventory-stock"), Get("orders"), Get("invoices"), Get("returns"), Get("categories"));
        Assert.Contains("không xóa hay đổi mã", e2);
        // Giá bán 0
        var zero = JsonNode.Parse(old)!.AsArray();
        zero[0]!["price"] = 0;
        var (e3, _) = CatalogGuard.ApplyProducts(old, zero.ToJsonString(), Get("inventory-stock"), Get("orders"), Get("invoices"), Get("returns"), Get("categories"));
        Assert.Contains("giá bán", e3);
    }
}
