using System.Text.Json.Nodes;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Shop;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Kiểm tra phần đồng bộ tồn kho theo lô và chuyển tin nhắn chat kiểu cũ khi server khởi động.</summary>
public class DataMaintenanceTests
{
    private static string SeedFile(string name, [System.Runtime.CompilerServices.CallerFilePath] string thisFile = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(thisFile)!, "..", "PharmaSoft.Web", "Seed", name));

    private static JsonArray Arr(string json) => JsonNode.Parse(json)!.AsArray();

    [Fact]
    public void Seed_ProductStock_EqualsSellableLots()
    {
        var products = Arr(File.ReadAllText(SeedFile("products.json")));
        var stock = Arr(File.ReadAllText(SeedFile("inventory-stock.json")));
        // Dữ liệu mẫu phải nhất quán sẵn: không cần sửa tồn / hạn dùng / tạo lô khi khởi động
        // (trạng thái thì phụ thuộc ngày chạy test nên không xét)
        Assert.Empty(DataMaintenance.ReconcileStock(products, stock).Where(c => !c.Contains("trạng thái")));
        foreach (var p in products.OfType<JsonObject>().Where(p => ShopService.Num(p, "stock") > 0))
            Assert.Contains(stock.OfType<JsonObject>(), l => ShopService.Str(l, "id") == ShopService.Str(p, "id"));
    }

    [Fact]
    public void Reconcile_ProductWithoutLots_GetsOpeningLot()
    {
        var products = Arr("""[{"id":"MED-X","name":"Thuốc X","stock":40,"minimum":10,"expiry":"01/01/2099","purchase":1000}]""");
        var stock = new JsonArray();
        var changes = DataMaintenance.ReconcileStock(products, stock);
        Assert.Contains(changes, c => c.Contains("tạo lô tồn đầu kỳ 40"));
        Assert.Equal(40, ShopService.Num(products[0], "stock"));
        var lot = Assert.Single(stock);
        Assert.Equal("MED-X", ShopService.Str(lot, "id"));
        Assert.Equal(40, ShopService.Num(lot, "quantity"));
        Assert.Equal("01/01/2099", ShopService.Str(lot, "expiry"));
    }

    [Fact]
    public void Reconcile_ProductStock_FollowsUnexpiredLots()
    {
        var products = Arr("""[{"id":"MED-Y","name":"Thuốc Y","stock":999,"minimum":5,"expiry":"01/01/2099"}]""");
        var stock = Arr("""
            [{"id":"MED-Y","batch":"A","quantity":30,"expiry":"01/01/2099"},
             {"id":"MED-Y","batch":"B","quantity":12,"expiry":"01/01/2098"},
             {"id":"MED-Y","batch":"HET-HAN","quantity":50,"expiry":"01/01/2020"}]
            """);
        DataMaintenance.ReconcileStock(products, stock);
        Assert.Equal(42, ShopService.Num(products[0], "stock"));   // lô hết hạn không tính vào tồn bán được
        Assert.Equal(3, stock.Count);                              // không tạo thêm lô
        Assert.Equal("01/01/2098", ShopService.Str(products[0], "expiry")); // hạn dùng = lô còn hạn sớm nhất
    }

    [Fact]
    public void Reconcile_ExpiredProductDate_MovesToNextValidLot()
    {
        // Lô đầu đã hết hạn nhưng còn lô khác còn hạn: sản phẩm không được bị chặn bán
        var products = Arr("""[{"id":"MED-Z","name":"Thuốc Z","stock":224,"minimum":50,"expiry":"18/09/2020"}]""");
        var stock = Arr("""
            [{"id":"MED-Z","batch":"CU","quantity":126,"expiry":"18/09/2020"},
             {"id":"MED-Z","batch":"MOI","quantity":98,"expiry":"06/12/2099"}]
            """);
        DataMaintenance.ReconcileStock(products, stock);
        Assert.Equal(98, ShopService.Num(products[0], "stock"));
        Assert.Equal("06/12/2099", ShopService.Str(products[0], "expiry"));
        Assert.False(ShopService.IsExpired(ShopService.Str(products[0], "expiry")));
    }

    [Fact]
    public void Reconcile_ProductWithoutLots_AlreadyExpired_StockBecomesZero()
    {
        var products = Arr("""[{"id":"MED-E","name":"Thuốc E","stock":118,"minimum":30,"expiry":"15/11/2020","status":"Còn hàng"}]""");
        var stock = new JsonArray();
        DataMaintenance.ReconcileStock(products, stock);
        Assert.Equal(118, ShopService.Num(Assert.Single(stock), "quantity"));   // lô hết hạn vẫn giữ để xuất hủy
        Assert.Equal(0, ShopService.Num(products[0], "stock"));
        Assert.Equal("Đã hết hạn", ShopService.Str(products[0], "status"));
    }

    [Fact]
    public void AssignLegacyChat_OnlyMessagesWithoutCustomer()
    {
        var chat = Arr("""[{"id":1,"sender":"customer","text":"a"},{"id":2,"sender":"customer","text":"b","customerId":"KH999"}]""");
        Assert.Equal(1, DataMaintenance.AssignLegacyChat(chat));
        Assert.Equal(DataMaintenance.LegacyChatCustomerId, ShopService.Str(chat[0], "customerId"));
        Assert.Equal("KH999", ShopService.Str(chat[1], "customerId"));
    }
}
