using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using PharmaSoft.Web.Auth;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Shop;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Kiểm tra nghiệp vụ bán hàng trên dữ liệu mẫu thật (kho JSON tạm): POS + khuyến mãi, trả hàng, hủy đơn đã thanh toán, lô hết hạn.</summary>
public class SalesFlowTests : IAsyncLifetime
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "pharmasoft-test-" + Guid.NewGuid().ToString("N"));
    private JsonFileStore _store = null!;
    private ShopService _shop = null!;
    private static readonly UserAccount Pharmacist = new() { Id = "TK003", Username = "duocsi01", Name = "Lê Hoàng Nam", Role = Roles.Pharmacist };
    private static readonly UserAccount Customer = new() { Id = "KH008642", Username = "customer01", Name = "Nguyễn Thị Hồng", Role = Roles.Customer, Phone = "0903 182 456" };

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
    private async Task<double> Points(string id) => ShopService.Num((await Load("pos-customers")).First(c => ShopService.Str(c, "id") == id), "points");
    private async Task<double> LotQty(string batch) => ShopService.Num((await Load("inventory-stock")).First(l => ShopService.Str(l, "batch") == batch), "quantity");
    private async Task<double> ProductStock(string id) => ShopService.Num((await Load("products")).First(p => ShopService.Str(p, "id") == id), "stock");

    [Fact]
    public async Task Return_RefundSplitsPromotion_RestocksLot_DeductsPoints()
    {
        var points0 = await Points("KH-008642");
        var lot0 = await LotQty("EF-2411-15");
        // 6 Efferalgan x 52.000 = 312.000, HEALTH10 giảm 31.200 → khách trả 280.800, được cộng 28 điểm
        var sale = await _shop.PosCheckoutAsync(Pharmacist, new PosCheckoutRequest(new() { new("MED-0006", 6) }, "KH-008642", "Chuyển khoản", 0, "HEALTH10"));
        Assert.True(sale.Ok, sale.Error);
        var order = Data(sale)["order"]!;
        Assert.Equal(280800, ShopService.Num(order, "total"));
        Assert.Equal(points0 + 28, await Points("KH-008642"));
        Assert.Equal(lot0 - 6, await LotQty("EF-2411-15"));
        var invoiceId = ShopService.Str(order, "invoiceId");

        // Trả 2 hộp: hoàn 2 x 52.000 x 90% = 93.600 (đã chia phần giảm của mã)
        var r1 = await _shop.CreateReturnAsync(Pharmacist, new ReturnCreateRequest(invoiceId, "MED-0006", 2, "Khách đổi ý"));
        Assert.True(r1.Ok, r1.Error);
        Assert.Equal(93600, ShopService.Num(Data(r1)["record"], "refund"));
        // Đang có phiếu chờ duyệt 2 hộp: chỉ còn trả được 4
        Assert.False((await _shop.CreateReturnAsync(Pharmacist, new ReturnCreateRequest(invoiceId, "MED-0006", 5, "x"))).Ok);

        var a1 = await _shop.ApproveReturnAsync(Pharmacist, ShopService.Str(Data(r1)["record"], "id"));
        Assert.True(a1.Ok, a1.Error);
        Assert.Equal(lot0 - 4, await LotQty("EF-2411-15"));                 // nhập lại đúng lô đã bán
        Assert.Equal(lot0 - 4, await ProductStock("MED-0006"));             // tồn sản phẩm khớp lô
        Assert.Equal(points0 + 28 - 9, await Points("KH-008642"));          // trừ 9 điểm cho 93.600 hoàn
        var saved = (await Load("orders")).First(o => ShopService.Str(o, "invoiceId") == invoiceId);
        Assert.Equal("Hoàn tiền một phần", ShopService.Str(saved, "paymentStatus"));

        // Trả nốt 4 hộp: tổng hoàn = 280.800 (không vượt số khách đã trả), hóa đơn Đã hoàn tiền
        var r2 = await _shop.CreateReturnAsync(Pharmacist, new ReturnCreateRequest(invoiceId, "MED-0006", 4, "Trả hết"));
        Assert.Equal(187200, ShopService.Num(Data(r2)["record"], "refund"));
        Assert.True((await _shop.ApproveReturnAsync(Pharmacist, ShopService.Str(Data(r2)["record"], "id"))).Ok);
        saved = (await Load("orders")).First(o => ShopService.Str(o, "invoiceId") == invoiceId);
        Assert.Equal("Đã hoàn tiền", ShopService.Str(saved, "paymentStatus"));
        Assert.Equal(lot0, await LotQty("EF-2411-15"));
        Assert.Equal(points0, await Points("KH-008642"));                   // trả hết thì hoàn hết điểm đã cộng
        Assert.False((await _shop.CreateReturnAsync(Pharmacist, new ReturnCreateRequest(invoiceId, "MED-0006", 1, "x"))).Ok);
    }

    [Fact]
    public async Task Return_Rejected_DoesNotCount_AndCannotApproveTwice()
    {
        var sale = await _shop.PosCheckoutAsync(Pharmacist, new PosCheckoutRequest(new() { new("MED-0011", 3) }, null, "Tiền mặt", 50000, null));
        var invoiceId = ShopService.Str(Data(sale)["order"], "invoiceId");
        var r = await _shop.CreateReturnAsync(Pharmacist, new ReturnCreateRequest(invoiceId, "MED-0011", 3, "x"));
        var id = ShopService.Str(Data(r)["record"], "id");
        Assert.True((await _shop.RejectReturnAsync(Pharmacist, id, new ReturnDecisionRequest("Bao bì đã mở"))).Ok);
        Assert.False((await _shop.ApproveReturnAsync(Pharmacist, id)).Ok);
        Assert.True((await _shop.CreateReturnAsync(Pharmacist, new ReturnCreateRequest(invoiceId, "MED-0011", 3, "Lần 2"))).Ok);
    }

    [Fact]
    public async Task Return_OnlineOrderNotDelivered_IsRejected()
    {
        var placed = await _shop.PlaceOrderAsync(Customer, new PlaceOrderRequest(new() { new("MED-0003", 1) }, "Nguyễn Thị Hồng", "0903 182 456", "12 Lê Lợi", null, "Chuyển khoản", null, false));
        var order = Data(placed)["order"]!;
        Assert.True((await _shop.UpdateOrderStatusAsync(Pharmacist, ShopService.Str(order, "id"), new OrderStatusRequest("confirm-payment", null))).Ok);
        // Đã thanh toán nhưng chưa giao: chưa được trả hàng
        var r = await _shop.CreateReturnAsync(Pharmacist, new ReturnCreateRequest(ShopService.Str(order, "invoiceId"), "MED-0003", 1, "x"));
        Assert.False(r.Ok);
        Assert.Contains("hoàn tất", r.Error);
    }

    [Fact]
    public async Task CancelPaidTransferOrder_WaitsForRefund()
    {
        var placed = await _shop.PlaceOrderAsync(Customer, new PlaceOrderRequest(new() { new("MED-0003", 1) }, "Nguyễn Thị Hồng", "0903 182 456", "12 Lê Lợi", null, "Chuyển khoản", null, false));
        var id = ShopService.Str(Data(placed)["order"], "id");
        await _shop.UpdateOrderStatusAsync(Pharmacist, id, new OrderStatusRequest("confirm-payment", null));
        Assert.True((await _shop.CancelOrderAsync(Customer, id, "Đổi ý")).Ok);
        var order = (await Load("orders")).First(o => ShopService.Str(o, "id") == id);
        Assert.Equal("Đã hủy", ShopService.Str(order, "orderStatus"));
        Assert.Equal("Chờ hoàn tiền", ShopService.Str(order, "paymentStatus"));
        Assert.True((await _shop.UpdateOrderStatusAsync(Pharmacist, id, new OrderStatusRequest("confirm-refund", null))).Ok);
        order = (await Load("orders")).First(o => ShopService.Str(o, "id") == id);
        Assert.Equal("Đã hoàn tiền", ShopService.Str(order, "paymentStatus"));
        Assert.False((await _shop.UpdateOrderStatusAsync(Pharmacist, id, new OrderStatusRequest("confirm-refund", null))).Ok);
    }

    [Fact]
    public async Task Checkout_LotExpiredWhileRunning_CannotSellIt()
    {
        // Lô Panadol LO-2405A18 (126 hộp) hết hạn trong lúc server đang chạy: chỉ còn 98 + 62 hộp bán được
        var stock = await Load("inventory-stock");
        stock.First(l => ShopService.Str(l, "batch") == "LO-2405A18")!["expiry"] = "01/01/2020";
        await _store.SaveAsync("inventory-stock", stock.ToJsonString(), "test", Array.Empty<AuditEntry>());
        var tooMany = await _shop.PosCheckoutAsync(Pharmacist, new PosCheckoutRequest(new() { new("MED-0001", 200) }, null, "Chuyển khoản", 0, null));
        Assert.False(tooMany.Ok);
        Assert.Contains("160", tooMany.Error);
        var ok = await _shop.PosCheckoutAsync(Pharmacist, new PosCheckoutRequest(new() { new("MED-0001", 160) }, null, "Chuyển khoản", 0, null));
        Assert.True(ok.Ok, ok.Error);
        Assert.Equal(160, Data(ok)["order"]!["items"]![0]!["lots"]!.AsArray().Sum(a => ShopService.Num(a, "quantity")));
    }

    [Fact]
    public async Task CashNotEnough_MessageUsesVietnameseMoney()
    {
        var r = await _shop.PosCheckoutAsync(Pharmacist, new PosCheckoutRequest(new() { new("MED-0010", 1) }, null, "Tiền mặt", 1000, null));
        Assert.False(r.Ok);
        Assert.Contains("126.000 VNĐ", r.Error);
    }
}
