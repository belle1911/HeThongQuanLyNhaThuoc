using System.Text.Json.Nodes;
using PharmaSoft.Web.Data.Relational;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Kiểm tra phần chép dữ liệu web (các collection JSON) sang các bảng quan hệ của schema Oracle.</summary>
public class RelationalMapperTests
{
    // ---------- Dữ liệu mẫu thật trong PharmaSoft.Web/Seed ----------
    /// <summary>Thư mục Seed tính từ vị trí file test này (chạy được cả khi build ra thư mục khác với -o).</summary>
    private static string SeedDir([System.Runtime.CompilerServices.CallerFilePath] string thisFile = "")
    {
        var fromSource = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(thisFile)!, "..", "PharmaSoft.Web", "Seed"));
        if (Directory.Exists(fromSource)) return fromSource;
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, "PharmaSoft.Web", "Seed"))) dir = dir.Parent;
        return Path.Combine(dir?.FullName ?? throw new DirectoryNotFoundException("Không tìm thấy PharmaSoft.Web/Seed"), "PharmaSoft.Web", "Seed");
    }

    private static Dictionary<string, string> SeedCollections() =>
        Directory.EnumerateFiles(SeedDir(), "*.json")
            .Where(f => Path.GetFileNameWithoutExtension(f) != "users")
            .ToDictionary(f => Path.GetFileNameWithoutExtension(f), f => File.ReadAllText(f));

    /// <summary>Tài khoản như AuthService lưu: có passwordHash, không có mật khẩu dạng chữ.</summary>
    private static string SeedUsers()
    {
        var arr = JsonNode.Parse(File.ReadAllText(Path.Combine(SeedDir(), "users.json")))!.AsArray();
        foreach (var u in arr.OfType<JsonObject>()) { u.Remove("password"); u["passwordHash"] = "pbkdf2$demo$" + u["id"]; }
        return arr.ToJsonString();
    }

    private static RelationalSnapshot MapSeed() => RelationalMapper.Map(SeedCollections(), SeedUsers());

    private static List<Dictionary<string, object?>> Rows(RelationalSnapshot s, string table)
    {
        var t = s[table];
        return t.Rows.Select(r => t.Columns.Select((c, i) => (c, v: r[i])).ToDictionary(x => x.c, x => x.v)).ToList();
    }

    private static decimal Dec(object? v) => Convert.ToDecimal(v);

    // ---------- Đủ dữ liệu cho các bảng chính ----------
    [Fact]
    public void Map_Seed_FillsMainTables()
    {
        var s = MapSeed();
        Assert.Empty(s.Warnings);                          // không nhóm nào bị bỏ qua vì lỗi
        Assert.Equal(12, s["medicines"].Rows.Count);
        Assert.Equal(7, s["orders"].Rows.Count);          // 6 hóa đơn + 2 đơn online, HD250624-0186 trùng nên gộp 1
        Assert.Equal(4, s["roles"].Rows.Count);           // admin, pharmacist, warehouse, customer
        Assert.Equal(4, s["users"].Rows.Count);
        Assert.Equal(5, s["employees"].Rows.Count);
        Assert.Equal(4, s["doctors"].Rows.Count);
        Assert.Equal(6, s["promotions"].Rows.Count);
        Assert.Equal(4, s["purchase_orders"].Rows.Count);
        Assert.NotEmpty(s["medicine_batches"].Rows);
        Assert.NotEmpty(s["order_items"].Rows);
        Assert.NotEmpty(s["payments"].Rows);
        Assert.NotEmpty(s["notifications"].Rows);
        Assert.Equal(2, s["chat_messages"].Rows.Count);
    }

    // ---------- Khóa ngoại đều trỏ tới dòng có thật ----------
    private static readonly (string Table, string Column, string Parent, string ParentKey)[] ForeignKeys =
    {
        ("users", "role_id", "roles", "role_id"),
        ("employees", "user_id", "users", "user_id"),
        ("doctors", "user_id", "users", "user_id"),
        ("customers", "user_id", "users", "user_id"),
        ("categories", "parent_category_id", "categories", "category_id"),
        ("medicines", "category_id", "categories", "category_id"),
        ("medicines", "manufacturer_id", "manufacturers", "manufacturer_id"),
        ("medicines", "default_supplier_id", "suppliers", "supplier_id"),
        ("medicine_batches", "medicine_id", "medicines", "medicine_id"),
        ("medicine_batches", "supplier_id", "suppliers", "supplier_id"),
        ("stock_movements", "batch_id", "medicine_batches", "batch_id"),
        ("stock_movements", "created_by", "users", "user_id"),
        ("purchase_orders", "supplier_id", "suppliers", "supplier_id"),
        ("purchase_orders", "created_by", "users", "user_id"),
        ("purchase_order_items", "purchase_order_id", "purchase_orders", "purchase_order_id"),
        ("purchase_order_items", "medicine_id", "medicines", "medicine_id"),
        ("purchase_order_items", "batch_id", "medicine_batches", "batch_id"),
        ("promotion_medicines", "promotion_id", "promotions", "promotion_id"),
        ("promotion_medicines", "medicine_id", "medicines", "medicine_id"),
        ("orders", "customer_id", "customers", "customer_id"),
        ("orders", "created_by", "users", "user_id"),
        ("orders", "promotion_id", "promotions", "promotion_id"),
        ("order_items", "order_id", "orders", "order_id"),
        ("order_items", "medicine_id", "medicines", "medicine_id"),
        ("payments", "order_id", "orders", "order_id"),
        ("chat_conversations", "customer_id", "customers", "customer_id"),
        ("chat_conversations", "doctor_id", "doctors", "doctor_id"),
        ("chat_messages", "conversation_id", "chat_conversations", "conversation_id"),
        ("notifications", "user_id", "users", "user_id"),
    };

    [Fact]
    public void Map_Seed_ForeignKeysResolve()
    {
        var s = MapSeed();
        foreach (var (table, column, parent, key) in ForeignKeys)
        {
            var parentKeys = Rows(s, parent).Select(r => Convert.ToInt64(r[key])).ToHashSet();
            foreach (var row in Rows(s, table))
                if (row[column] is { } v)
                    Assert.True(parentKeys.Contains(Convert.ToInt64(v)), $"{table}.{column} = {v} không có trong {parent}.{key}");
        }
    }

    // ---------- Thỏa các ràng buộc CHECK của schema ----------
    [Fact]
    public void Map_Seed_ChecksHold()
    {
        var s = MapSeed();
        foreach (var o in Rows(s, "orders"))
        {
            Assert.Equal(Dec(o["total_amount"]), Dec(o["subtotal"]) - Dec(o["discount_amount"]) + Dec(o["shipping_fee"]));
            Assert.True(Dec(o["subtotal"]) >= 0 && Dec(o["discount_amount"]) >= 0 && Dec(o["shipping_fee"]) >= 0 && Dec(o["total_amount"]) >= 0);
            Assert.Contains((string)o["order_status"]!, new[] { "PENDING", "CONFIRMED", "SHIPPING", "COMPLETED", "CANCELLED", "RETURNED" });
            Assert.Contains((string)o["payment_status"]!, new[] { "UNPAID", "PAID", "REFUNDED" });
            Assert.Contains((string)o["channel"]!, new[] { "POS", "ONLINE" });
        }
        foreach (var p in Rows(s, "payments"))
        {
            Assert.Contains((string)p["method"]!, new[] { "CASH", "CARD", "BANK_TRANSFER", "E_WALLET", "COD" });
            Assert.True(Dec(p["amount"]) > 0);
        }
        foreach (var i in Rows(s, "order_items")) Assert.True(Convert.ToInt32(i["quantity"]) > 0);
        foreach (var i in Rows(s, "purchase_order_items")) Assert.True(Convert.ToInt32(i["quantity"]) > 0);
        foreach (var po in Rows(s, "purchase_orders"))
            Assert.Contains((string)po["status"]!, new[] { "DRAFT", "ORDERED", "RECEIVED", "CANCELLED" });
        foreach (var b in Rows(s, "medicine_batches"))
        {
            var imported = Convert.ToInt32(b["quantity_imported"]); var onHand = Convert.ToInt32(b["quantity_on_hand"]);
            Assert.True(imported > 0 && onHand >= 0 && onHand <= imported);
            Assert.NotNull(b["expiry_date"]);
        }
        foreach (var p in Rows(s, "promotions"))
        {
            Assert.Contains((string)p["discount_type"]!, new[] { "PERCENT", "AMOUNT" });
            Assert.True(Dec(p["discount_value"]) > 0);
            if ((string)p["discount_type"]! == "PERCENT") Assert.True(Dec(p["discount_value"]) <= 100);
            Assert.True((DateTime)p["end_date"]! > (DateTime)p["start_date"]!);
        }
        foreach (var m in Rows(s, "stock_movements"))
        {
            Assert.Contains((string)m["movement_type"]!, new[] { "PURCHASE", "SALE", "RETURN", "ADJUSTMENT", "EXPIRED", "DAMAGED" });
            Assert.NotEqual(0, Convert.ToInt32(m["quantity_change"]));
        }
        foreach (var m in Rows(s, "chat_messages")) Assert.Contains((string)m["sender_type"]!, new[] { "CUSTOMER", "DOCTOR", "BOT" });
        foreach (var c in Rows(s, "chat_conversations"))
            Assert.True((string)c["conversation_type"]! == "DOCTOR" ? c["doctor_id"] != null : c["doctor_id"] == null);
        foreach (var c in Rows(s, "customers"))
            Assert.True(c["gender"] is null or "M" or "F" or "O");
    }

    // ---------- Không trùng các cột UNIQUE ----------
    [Fact]
    public void Map_Seed_UniquesHold()
    {
        var s = MapSeed();
        void Unique(string table, params string[] cols)
        {
            var keys = Rows(s, table).Select(r => string.Join("|", cols.Select(c => r[c]?.ToString() ?? "")))
                .Where(k => k.Replace("|", "").Length > 0).ToList();
            Assert.True(keys.Count == keys.Distinct().Count(), $"{table}({string.Join(",", cols)}) bị trùng");
        }
        Unique("medicines", "medicine_code");
        Unique("orders", "invoice_code");
        Unique("purchase_orders", "order_code");
        Unique("promotions", "promo_code");
        Unique("categories", "category_name");
        Unique("manufacturers", "manufacturer_name");
        Unique("roles", "role_name");
        Unique("users", "username");
        Unique("users", "email");
        Unique("employees", "employee_code");
        Unique("employees", "user_id");
        Unique("doctors", "user_id");
        Unique("customers", "user_id");
        Unique("medicine_batches", "medicine_id", "batch_number");
        Unique("promotion_medicines", "promotion_id", "medicine_id");
    }

    // ---------- Ghép nhân viên với tài khoản ----------
    [Fact]
    public void Map_Employee_LinkedByEmailPrefix()
    {
        var s = MapSeed();
        var admin = Rows(s, "users").Single(u => (string)u["username"]! == "admin");
        var emp = Rows(s, "employees").Single(e => Convert.ToInt64(e["user_id"] ?? -1L) == Convert.ToInt64(admin["user_id"]));
        Assert.NotNull(emp["employee_code"]);
    }

    // ---------- Gộp khách hàng trùng số điện thoại ----------
    [Fact]
    public void Map_Customers_DedupeByPhone()
    {
        var collections = new Dictionary<string, string>
        {
            ["partners-customer"] = """[{"id":"KH1","name":"Nguyễn Thị Hồng","phone":"0903 182 456","email":"hong@x.vn","gender":"Nữ","points":10}]""",
            ["pos-customers"] = """[{"id":"KH9","name":"Nguyễn Thị Hồng","phone":"0903182456","level":"Bạc","points":20}]""",
        };
        var s = RelationalMapper.Map(collections, null);
        var c = Assert.Single(Rows(s, "customers"));
        Assert.Equal("F", c["gender"]);
    }

    // ---------- Bán tại quầy qua API cũng nằm trong collection "orders" ----------
    [Fact]
    public void Map_PosSaleInOrdersCollection_IsChannelPos()
    {
        var collections = new Dictionary<string, string>
        {
            ["products"] = """[{"id":"MED-1","name":"Thuốc A","price":10000,"purchase":7000}]""",
            ["orders"] = """
                [{"id":"DH261129-1","invoiceId":"HD261129-1","customerId":"KL-WALKIN","customerName":"Khách lẻ","note":"Bán tại quầy POS • Tiền mặt",
                  "employee":"Nguyễn Minh Tuấn","createdAt":"10:00:00 29/11/2026","items":[{"productId":"MED-1","quantity":2,"unitPrice":10000}],
                  "subtotal":20000,"discount":0,"shippingFee":0,"total":20000,"paymentMethod":"Tiền mặt","paymentStatus":"Đã thanh toán","orderStatus":"Hoàn tất"},
                 {"id":"DH2","invoiceId":"HD2","customerId":"KH1","customerName":"Hồng","createdAt":"10:00:00 29/11/2026",
                  "items":[{"productId":"MED-1","quantity":1,"unitPrice":10000}],"subtotal":10000,"shippingFee":30000,"total":40000,
                  "paymentMethod":"COD","paymentStatus":"Chưa thanh toán","orderStatus":"Đã tiếp nhận"}]
                """,
        };
        var users = """[{"id":"TK001","username":"admin","name":"Nguyễn Minh Tuấn","role":"admin","passwordHash":"x"}]""";
        var orders = Rows(RelationalMapper.Map(collections, users), "orders");
        var pos = orders.Single(o => (string)o["invoice_code"]! == "HD261129-1");
        Assert.Equal("POS", pos["channel"]);
        Assert.Equal(1L, Convert.ToInt64(pos["created_by"]));            // nhân viên bán = tài khoản admin
        Assert.Equal("ONLINE", orders.Single(o => (string)o["invoice_code"]! == "HD2")["channel"]);
    }

    // ---------- Dữ liệu hỏng không làm sập ----------
    [Fact]
    public void Map_MalformedInput_DoesNotThrow()
    {
        RelationalMapper.Map(new Dictionary<string, string>(), null);
        RelationalMapper.Map(new Dictionary<string, string> { ["products"] = "{không phải json", ["orders"] = "42" }, "rác");
        var s = RelationalMapper.Map(new Dictionary<string, string>
        {
            ["products"] = """[{"id":"MED-1"},{"name":"Không mã"},null,5]""",
            ["inventory-stock"] = """[{"name":"x","batch":"L1","expiry":"abc","quantity":0}]""",
            ["invoices"] = """[{"id":"HD1","date":"abc","items":[{"id":"MED-1","quantity":0,"price":-5}]}]""",
            ["promotions"] = """[{"code":"P1","type":"Theo phần trăm","value":250,"start":"10/10/2026","end":"01/01/2026"}]""",
        }, "[]");
        Assert.Single(s["medicines"].Rows);                  // dòng có mã mới vào bảng
        Assert.Empty(s["medicine_batches"].Rows);           // lô không có hạn dùng hợp lệ bị bỏ
        foreach (var o in Rows(s, "orders"))
            Assert.Equal(Dec(o["total_amount"]), Dec(o["subtotal"]) - Dec(o["discount_amount"]) + Dec(o["shipping_fee"]));
        var p = Assert.Single(Rows(s, "promotions"));
        Assert.True(Dec(p["discount_value"]) <= 100);
        Assert.True((DateTime)p["end_date"]! > (DateTime)p["start_date"]!);
    }

    // ---------- Thứ tự xóa: con trước cha ----------
    [Fact]
    public void DeleteOrder_ChildrenBeforeParents()
    {
        var order = RelationalSnapshot.DeleteOrder.ToList();
        foreach (var (table, _, parent, _) in ForeignKeys)
            if (table != parent) Assert.True(order.IndexOf(table) < order.IndexOf(parent), $"{table} phải xóa trước {parent}");
        var insert = MapSeed().Tables.Select(t => t.Name).ToList();
        foreach (var (table, _, parent, _) in ForeignKeys)
            if (table != parent) Assert.True(insert.IndexOf(parent) < insert.IndexOf(table), $"{parent} phải chèn trước {table}");
    }
}
