using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using PharmaSoft.Web.Auth;

namespace PharmaSoft.Web.Data.Relational;

/// <summary>Giá trị ghi vào cột kiểu JSON của Oracle.</summary>
public sealed record JsonText(string Value);

/// <summary>Dữ liệu của một bảng: tên cột và các dòng (giá trị theo đúng thứ tự cột).</summary>
public sealed class TableData
{
    public string Name { get; }
    public string[] Columns { get; }
    public List<object?[]> Rows { get; } = new();

    public TableData(string name, params string[] columns) { Name = name; Columns = columns; }

    public void Add(params object?[] values) => Rows.Add(values);
}

/// <summary>Toàn bộ dữ liệu quan hệ dựng từ các collection của web, sẵn sàng chèn vào Oracle.</summary>
public sealed class RelationalSnapshot
{
    /// <summary>Theo thứ tự chèn: bảng cha trước bảng con.</summary>
    public IReadOnlyList<TableData> Tables { get; }

    /// <summary>Các nhóm dữ liệu không chép được (để ghi log), dạng "tên bước: lỗi".</summary>
    public IReadOnlyList<string> Warnings { get; }

    public RelationalSnapshot(IReadOnlyList<TableData> tables, IReadOnlyList<string>? warnings = null)
    {
        Tables = tables;
        Warnings = warnings ?? Array.Empty<string>();
    }

    public TableData this[string table] => Tables.First(t => t.Name == table);

    /// <summary>Thứ tự chèn cố định (cha trước con). AUDIT_LOGS và SYSTEM_SETTINGS không nằm trong đồng bộ.</summary>
    public static readonly string[] InsertOrder =
    {
        "roles", "users", "employees", "doctors", "customers",
        "categories", "manufacturers", "suppliers", "medicines", "medicine_batches", "stock_movements",
        "purchase_orders", "purchase_order_items", "promotions", "promotion_medicines",
        "carts", "cart_items", "prescriptions", "orders", "order_items", "payments",
        "chat_conversations", "chat_messages", "notifications",
    };

    /// <summary>Thứ tự xóa: con trước cha.</summary>
    public static readonly string[] DeleteOrder = InsertOrder.Reverse().ToArray();
}

/// <summary>
/// Chép dữ liệu web (các collection JSON) sang các bảng quan hệ của schema Oracle (Database/PHARMASOFT_oracle23ai_schema.sql).
/// Code thuần, không cần Oracle: khóa chính được gán sẵn 1..n, khóa ngoại được ghép theo mã/tên/số điện thoại.
/// Dữ liệu thiếu hoặc sai được chỉnh cho thỏa ràng buộc CHECK/UNIQUE, dòng không cứu được thì bỏ qua.
/// </summary>
public static class RelationalMapper
{
    public static RelationalSnapshot Map(IReadOnlyDictionary<string, string> collections, string? usersJson) =>
        new Builder(collections, usersJson).Build();

    private sealed class Builder
    {
        private readonly IReadOnlyDictionary<string, string> _collections;
        private readonly string? _usersJson;
        private readonly Dictionary<string, TableData> _t = new();
        private static readonly JsonSerializerOptions JsonOut = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

        // Bảng tra để ghép khóa ngoại
        private readonly Dictionary<string, long> _roleId = new();
        private readonly Dictionary<string, long> _userBySource = new(), _userByUsername = new(StringComparer.OrdinalIgnoreCase),
            _userByEmail = new(StringComparer.OrdinalIgnoreCase), _userByName = new(), _userByPhone = new();
        private readonly Dictionary<long, string> _userRole = new();
        private long? _adminUser;
        private readonly Dictionary<string, long> _doctorBySource = new();
        private readonly Dictionary<string, long> _customerByPhone = new(), _customerByName = new();
        private readonly Dictionary<long, long> _customerByUser = new();
        private readonly Dictionary<string, long> _categoryByName = new(), _manufacturerByName = new();
        private readonly List<(string Norm, long Id)> _suppliers = new();
        private readonly Dictionary<string, long> _medicineByCode = new(StringComparer.OrdinalIgnoreCase), _medicineByName = new();
        private readonly Dictionary<long, decimal> _medicineCost = new();
        private readonly Dictionary<(long, string), long> _batchByMedicine = new();
        private readonly Dictionary<long, long> _firstBatchOfMedicine = new();
        private readonly Dictionary<string, long> _promotionByCode = new(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> _invoiceCodes = new(StringComparer.OrdinalIgnoreCase);

        public Builder(IReadOnlyDictionary<string, string> collections, string? usersJson)
        {
            _collections = collections;
            _usersJson = usersJson;
            Table("roles", "role_id", "role_name", "description");
            Table("users", "user_id", "role_id", "full_name", "username", "password_hash", "email", "phone", "profile", "is_active", "last_login_at", "created_at");
            Table("employees", "employee_id", "user_id", "employee_code", "position", "hire_date");
            Table("doctors", "doctor_id", "user_id", "specialty", "years_experience", "bio", "is_available");
            Table("customers", "customer_id", "user_id", "full_name", "phone", "email", "address", "date_of_birth", "gender", "loyalty_points", "preferences", "created_at");
            Table("categories", "category_id", "parent_category_id", "category_name", "description", "is_active");
            Table("manufacturers", "manufacturer_id", "manufacturer_name", "country");
            Table("suppliers", "supplier_id", "supplier_name", "contact_person", "phone", "email", "address", "tax_code", "is_active");
            Table("medicines", "medicine_id", "category_id", "manufacturer_id", "default_supplier_id", "medicine_code", "barcode", "medicine_name", "unit",
                "requires_prescription", "cost_price", "sale_price", "min_stock_level", "attributes", "is_active");
            Table("medicine_batches", "batch_id", "medicine_id", "supplier_id", "batch_number", "manufacture_date", "expiry_date", "import_price", "quantity_imported", "quantity_on_hand", "received_at");
            Table("stock_movements", "movement_id", "batch_id", "movement_type", "quantity_change", "reference_type", "note", "created_by", "created_at");
            Table("purchase_orders", "purchase_order_id", "order_code", "supplier_id", "created_by", "order_date", "status", "total_amount", "note", "received_at");
            Table("purchase_order_items", "purchase_order_item_id", "purchase_order_id", "medicine_id", "batch_number", "expiry_date", "quantity", "unit_cost", "batch_id");
            Table("promotions", "promotion_id", "promo_code", "promo_name", "discount_type", "discount_value", "max_discount", "min_order_amount", "start_date", "end_date",
                "usage_limit", "used_count", "applies_to_all", "rules", "is_active");
            Table("promotion_medicines", "promotion_id", "medicine_id");
            Table("carts", "cart_id", "customer_id");
            Table("cart_items", "cart_item_id", "cart_id", "medicine_id", "quantity");
            Table("prescriptions", "prescription_id", "customer_id", "status");
            Table("orders", "order_id", "invoice_code", "channel", "customer_id", "created_by", "promotion_id", "order_date", "subtotal", "discount_amount", "shipping_fee",
                "total_amount", "order_status", "payment_status", "shipping_address", "note");
            Table("order_items", "order_item_id", "order_id", "medicine_id", "quantity", "unit_price", "unit_cost");
            Table("payments", "payment_id", "order_id", "method", "amount", "transaction_ref", "paid_at");
            Table("chat_conversations", "conversation_id", "conversation_type", "customer_id", "doctor_id", "status", "started_at");
            Table("chat_messages", "message_id", "conversation_id", "sender_type", "content", "metadata", "is_read", "sent_at");
            Table("notifications", "notification_id", "user_id", "notification_type", "title", "message", "payload", "is_read", "created_at");
        }

        private void Table(string name, params string[] columns) => _t[name] = new TableData(name, columns);

        private long NextId(string table) => _t[table].Rows.Count + 1;

        public RelationalSnapshot Build()
        {
            Step(Roles_); Step(Users); Step(Employees); Step(Doctors); Step(Customers);
            Step(Categories); Step(Manufacturers); Step(Suppliers); Step(Medicines); Step(Batches);
            Step(PurchaseOrders); Step(StockMovements); Step(Promotions);
            Step(OnlineOrders); Step(Invoices); Step(Chat); Step(Notifications);
            return new RelationalSnapshot(RelationalSnapshot.InsertOrder.Select(n => _t[n]).ToList(), _warnings);
        }

        /// <summary>Lỗi bất ngờ ở một nhóm không được làm hỏng các nhóm còn lại.</summary>
        private readonly List<string> _warnings = new();

        private void Step(Action action)
        {
            try { action(); }
            catch (Exception ex) { _warnings.Add($"{action.Method.Name}: {ex.GetType().Name}: {ex.Message}"); }
        }

        /// <summary>Duyệt từng phần tử, phần tử lỗi thì bỏ qua.</summary>
        private static void Each(IEnumerable<JsonObject> items, Action<JsonObject> action)
        {
            foreach (var item in items) { try { action(item); } catch (Exception) { /* bỏ qua dòng lỗi */ } }
        }

        // ================= Đọc dữ liệu =================
        private List<JsonObject> Collection(string name) =>
            _collections.TryGetValue(name, out var json) ? Objects(json) : new List<JsonObject>();

        private static List<JsonObject> Objects(string? json)
        {
            if (string.IsNullOrWhiteSpace(json)) return new();
            try { return JsonNode.Parse(json) is JsonArray arr ? arr.OfType<JsonObject>().ToList() : new(); }
            catch (JsonException) { return new(); }
        }

        private static string? S(JsonObject o, string key)
        {
            var node = o[key];
            if (node is not JsonValue v) return null;
            var s = v.TryGetValue<string>(out var str) ? str : v.ToJsonString().Trim('"');
            return string.IsNullOrWhiteSpace(s) ? null : s.Trim();
        }

        private static decimal? D(JsonObject o, string key)
        {
            var node = o[key];
            if (node is not JsonValue v) return null;
            if (v.TryGetValue<decimal>(out var d)) return d;
            if (v.TryGetValue<double>(out var f)) return (decimal)f;
            var s = v.TryGetValue<string>(out var str) ? str : null;
            if (s == null) return null;
            var digits = Regex.Replace(s, @"[^\d\-]", "");
            return decimal.TryParse(digits, NumberStyles.Integer, CultureInfo.InvariantCulture, out var r) ? r : null;
        }

        private static int Int(JsonObject o, string key) => (int)Math.Round(D(o, key) ?? 0);
        private static bool B(JsonObject o, string key) => o[key] is JsonValue v && v.TryGetValue<bool>(out var b) && b;

        private static string Norm(string? s) => Regex.Replace((s ?? "").Trim().ToLowerInvariant(), @"\s+", " ");
        private static string Digits(string? s) => Regex.Replace(s ?? "", @"\D", "");
        private static string? Trunc(string? s, int max) => s == null ? null : s.Length <= max ? s : s[..max];

        private static JsonText Json(object value) => new(JsonSerializer.Serialize(value, JsonOut));

        /// <summary>Đọc ngày giờ kiểu Việt Nam: "24/06/2025", "24/06/2025, 14:25", "08:18:06 11/11/2026", "2025-06-24"...</summary>
        internal static DateTime? ParseDateTime(string? value)
        {
            if (string.IsNullOrWhiteSpace(value)) return null;
            DateTime? date = null;
            var m = Regex.Match(value, @"(\d{1,2})/(\d{1,2})/(\d{4})");
            var iso = Regex.Match(value, @"(\d{4})-(\d{1,2})-(\d{1,2})");
            try
            {
                if (m.Success) date = new DateTime(int.Parse(m.Groups[3].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[1].Value));
                else if (iso.Success) date = new DateTime(int.Parse(iso.Groups[1].Value), int.Parse(iso.Groups[2].Value), int.Parse(iso.Groups[3].Value));
            }
            catch (ArgumentOutOfRangeException) { return null; }
            if (date == null) return null;
            var t = Regex.Match(value, @"(?<![\d/])(\d{1,2}):(\d{2})(?::(\d{2}))?");
            if (t.Success)
            {
                var h = int.Parse(t.Groups[1].Value); var mi = int.Parse(t.Groups[2].Value); var se = t.Groups[3].Success ? int.Parse(t.Groups[3].Value) : 0;
                if (h < 24 && mi < 60 && se < 60) date = date.Value.Add(new TimeSpan(h, mi, se));
            }
            return date;
        }

        /// <summary>Chỉ có giờ ("14:32") thì lấy ngày hôm nay.</summary>
        private static DateTime TimeToday(string? value)
        {
            if (ParseDateTime(value) is { } full) return full;
            var t = Regex.Match(value ?? "", @"(\d{1,2}):(\d{2})");
            if (t.Success && int.Parse(t.Groups[1].Value) < 24 && int.Parse(t.Groups[2].Value) < 60)
                return DateTime.Today.Add(new TimeSpan(int.Parse(t.Groups[1].Value), int.Parse(t.Groups[2].Value), 0));
            return DateTime.Now;
        }

        // ================= Tài khoản & con người =================
        private void Roles_()
        {
            foreach (var role in Roles.All)
            {
                var id = NextId("roles");
                _roleId[role] = id;
                _t["roles"].Add(id, role.ToUpperInvariant(), Roles.Descriptions.TryGetValue(role, out var d) ? Trunc(d, 255) : null);
            }
        }

        private void Users()
        {
            Each(Objects(_usersJson), u =>
            {
                var username = S(u, "username");
                if (username == null || _userByUsername.ContainsKey(username)) return;
                var role = S(u, "role") is { } r && _roleId.ContainsKey(r) ? r : Roles.Customer;
                var email = S(u, "email");
                if (email != null && _userByEmail.ContainsKey(email)) email = null;
                var id = NextId("users");
                var name = S(u, "name") ?? username;
                _t["users"].Add(id, _roleId[role], Trunc(name, 150), Trunc(username, 80), Trunc(S(u, "passwordHash") ?? "(chưa đặt mật khẩu)", 255),
                    Trunc(email, 150), Trunc(S(u, "phone"), 20),
                    Json(new { sourceId = S(u, "id"), initials = S(u, "initials"), description = S(u, "description"), phoneVerified = B(u, "phoneVerified") }),
                    S(u, "status") is null or "active" ? 1 : 0, ParseDateTime(S(u, "lastLoginAt")), ParseDateTime(S(u, "createdAt")) ?? DateTime.Now);
                _userByUsername[username] = id;
                _userRole[id] = role;
                if (S(u, "id") is { } sid) _userBySource[sid] = id;
                if (email != null) _userByEmail[email] = id;
                _userByName.TryAdd(Norm(name), id);
                if (Digits(S(u, "phone")) is { Length: > 0 } ph) _userByPhone.TryAdd(ph, id);
                if (role == Roles.Admin) _adminUser ??= id;
            });
            _adminUser ??= _t["users"].Rows.Count > 0 ? 1 : null;
        }

        private void Employees()
        {
            var used = new HashSet<long>();
            var codes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Each(Collection("partners-employee"), e =>
            {
                var code = S(e, "id");
                if (code == null || !codes.Add(code)) return;
                long? user = null;
                if (S(e, "account") is { } acc)
                {
                    if (_userByUsername.TryGetValue(acc, out var byName)) user = byName;
                    else user = _userByEmail.Where(p => p.Key.Split('@')[0].Equals(acc, StringComparison.OrdinalIgnoreCase)).Select(p => (long?)p.Value).FirstOrDefault();
                }
                if (user == null && S(e, "email") is { } em && _userByEmail.TryGetValue(em, out var byEmail)) user = byEmail;
                if (user != null && !used.Add(user.Value)) user = null;
                _t["employees"].Add(NextId("employees"), user, Trunc(code, 30), Trunc(S(e, "position"), 100), ParseDateTime(S(e, "startDate")));
            });
        }

        private void Doctors()
        {
            var used = new HashSet<long>();
            Each(Collection("doctors"), d =>
            {
                var name = S(d, "name") ?? "Bác sĩ";
                long? user = _userByName.TryGetValue(Norm(name), out var u) && _userRole.GetValueOrDefault(u) == Roles.Pharmacist && used.Add(u) ? u : null;
                var years = Digits(S(d, "experience"));
                var id = NextId("doctors");
                _t["doctors"].Add(id, user, Trunc(S(d, "specialty"), 150), years.Length is > 0 and <= 3 ? int.Parse(years) : null,
                    Trunc($"{name}{(S(d, "experience") is { } ex ? " — " + ex : "")}", 1000), S(d, "status") == "Đang trực tuyến" ? 1 : 0);
                if (S(d, "id") is { } sid) _doctorBySource[sid] = id;
            });
        }

        private void Customers()
        {
            var rows = new List<Dictionary<string, object?>>();
            var byKey = new Dictionary<string, Dictionary<string, object?>>();
            void Upsert(string? name, string? phone, string? email, string? address, DateTime? dob, string? gender, int points, long? user, object extra)
            {
                if (name == null && phone == null) return;
                var key = Digits(phone) is { Length: > 0 } p ? "p:" + p : email != null ? "e:" + email.ToLowerInvariant() : "n:" + Norm(name);
                if (!byKey.TryGetValue(key, out var row))
                {
                    row = new()
                    {
                        ["name"] = name ?? phone, ["phone"] = phone, ["email"] = null, ["address"] = null, ["dob"] = null, ["gender"] = null,
                        ["user"] = null, ["points"] = 0, ["extra"] = new List<object>(),
                    };
                    byKey[key] = row; rows.Add(row);
                }
                row["email"] ??= email; row["address"] ??= address; row["dob"] ??= dob; row["gender"] ??= gender; row["user"] ??= user;
                row["points"] = Math.Max((int)row["points"]!, Math.Max(0, points));
                ((List<object>)row["extra"]!).Add(extra);
            }
            static string? Gender(string? g) => g == null ? null : Norm(g) switch { "nam" => "M", "nữ" or "nu" => "F", _ => "O" };

            Each(Collection("partners-customer"), c => Upsert(S(c, "name"), S(c, "phone"), S(c, "email"), S(c, "address"), ParseDateTime(S(c, "dob")),
                Gender(S(c, "gender")), Int(c, "points"), null, new { sourceId = S(c, "id"), level = S(c, "level"), status = S(c, "status"), notes = S(c, "notes") }));
            Each(Collection("pos-customers"), c => Upsert(S(c, "name"), S(c, "phone"), null, null, null, null, Int(c, "points"), null,
                new { sourceId = S(c, "id"), level = S(c, "level") }));
            foreach (var (uid, role) in _userRole.Where(p => p.Value == Roles.Customer))
            {
                var u = _t["users"].Rows[(int)uid - 1];
                Upsert(u[2] as string, u[6] as string, u[5] as string, null, null, null, 0, uid, new { account = u[3] });
            }

            var usedUsers = new HashSet<long>();
            foreach (var row in rows)
            {
                var phone = Digits(row["phone"] as string);
                long? user = row["user"] as long?;
                if (user == null && phone.Length > 0 && _userByPhone.TryGetValue(phone, out var up) && _userRole.GetValueOrDefault(up) == Roles.Customer) user = up;
                if (user != null && !usedUsers.Add(user.Value)) user = null;
                var id = NextId("customers");
                _t["customers"].Add(id, user, Trunc(row["name"] as string, 150), Trunc(row["phone"] as string, 20), Trunc(row["email"] as string, 150),
                    Trunc(row["address"] as string, 300), row["dob"], row["gender"], row["points"], Json(new { sources = row["extra"] }), DateTime.Now);
                if (phone.Length > 0) _customerByPhone.TryAdd(phone, id);
                _customerByName.TryAdd(Norm(row["name"] as string), id);
                if (user != null) _customerByUser[user.Value] = id;
            }
        }

        private long? FindCustomer(string? userSourceId, string? phone, string? name)
        {
            if (userSourceId != null && _userBySource.TryGetValue(userSourceId, out var u) && _customerByUser.TryGetValue(u, out var byUser)) return byUser;
            if (Digits(phone) is { Length: > 0 } p && _customerByPhone.TryGetValue(p, out var byPhone)) return byPhone;
            if (name != null && Norm(name) != "khách lẻ" && _customerByName.TryGetValue(Norm(name), out var byName)) return byName;
            return null;
        }

        private long? FindUserByName(string? name) => name != null && _userByName.TryGetValue(Norm(name), out var id) ? id : null;

        // ================= Danh mục =================
        private long? CategoryId(string? name, string? description = null, int active = 1)
        {
            if (name == null) return null;
            var key = Norm(name);
            if (_categoryByName.TryGetValue(key, out var id)) return id;
            id = NextId("categories");
            _t["categories"].Add(id, null, Trunc(name, 120), Trunc(description, 500), active);
            _categoryByName[key] = id;
            return id;
        }

        private void Categories()
        {
            Each(Collection("categories"), c => CategoryId(S(c, "name"), S(c, "description"), S(c, "status") == "Tạm ẩn" ? 0 : 1));
            Each(Collection("products"), p => CategoryId(S(p, "category")));
        }

        private void Manufacturers()
        {
            Each(Collection("products"), p =>
            {
                if (S(p, "manufacturer") is not { } name || _manufacturerByName.ContainsKey(Norm(name))) return;
                var id = NextId("manufacturers");
                _t["manufacturers"].Add(id, Trunc(name, 180), Trunc(S(p, "origin"), 100));
                _manufacturerByName[Norm(name)] = id;
            });
        }

        private long? FindSupplier(string? name)
        {
            if (name == null) return null;
            var key = Norm(name);
            foreach (var (n, id) in _suppliers) if (n == key) return id;
            foreach (var (n, id) in _suppliers) if (n.Contains(key) || key.Contains(n)) return id;
            return null;
        }

        private long SupplierId(string name, string? contact = null, string? phone = null, string? email = null, string? address = null, string? tax = null, int active = 1)
        {
            if (FindSupplier(name) is { } existing) return existing;
            var id = NextId("suppliers");
            _t["suppliers"].Add(id, Trunc(name, 180), Trunc(contact, 150), Trunc(phone, 20), Trunc(email, 150), Trunc(address, 300), Trunc(tax, 30), active);
            _suppliers.Add((Norm(name), id));
            return id;
        }

        private void Suppliers()
        {
            Each(Collection("partners-supplier"), s =>
            {
                if (S(s, "name") is not { } name || _suppliers.Any(x => x.Norm == Norm(name))) return;
                var id = NextId("suppliers");
                _t["suppliers"].Add(id, Trunc(name, 180), Trunc(S(s, "contact"), 150), Trunc(S(s, "phone"), 20), Trunc(S(s, "email"), 150),
                    Trunc(S(s, "address"), 300), Trunc(S(s, "tax"), 30), S(s, "status") == "Tạm ngưng" ? 0 : 1);
                _suppliers.Add((Norm(name), id));
            });
            Each(Collection("inventory-receipts"), r => { if (S(r, "supplier") is { } n) SupplierId(n); });
        }

        private void Medicines()
        {
            Each(Collection("products"), p =>
            {
                var code = S(p, "id");
                if (code == null || _medicineByCode.ContainsKey(code)) return;
                var name = S(p, "name") ?? code;
                var id = NextId("medicines");
                var tags = new List<string>();
                if (B(p, "featured")) tags.Add("Nổi bật");
                if (B(p, "newArrival")) tags.Add("Hàng mới");
                if (S(p, "status") is { } st) tags.Add(st);
                var image = S(p, "image") is { } img && img.StartsWith("http") && img.Length <= 500 ? img : null;
                var cost = Math.Max(0, D(p, "purchase") ?? 0);
                _t["medicines"].Add(id, CategoryId(S(p, "category")), S(p, "manufacturer") is { } mf ? _manufacturerByName.GetValueOrDefault(Norm(mf)) : null, null,
                    Trunc(code, 40), Trunc(S(p, "barcode"), 50), Trunc(name, 200), Trunc(S(p, "unit") ?? "Hộp", 40),
                    B(p, "prescription") ? 1 : 0, cost, Math.Max(0, D(p, "price") ?? 0), Math.Max(0, Int(p, "minimum")),
                    Json(new
                    {
                        activeIngredient = S(p, "ingredient") ?? "", strength = S(p, "strength") ?? "", dosageForm = S(p, "form") ?? "",
                        usage = S(p, "description") ?? "", contraindications = Array.Empty<string>(), tags,
                        origin = S(p, "origin"), discountPercent = D(p, "discount") ?? 0, expiry = S(p, "expiry"),
                    }),
                    p["listed"] is JsonValue lv && lv.TryGetValue<bool>(out var listed) && !listed ? 0 : 1);
                _medicineByCode[code] = id;
                _medicineByName.TryAdd(Norm(name), id);
                _medicineCost[id] = cost;
            });
        }

        private long? FindMedicine(string? code, string? name)
        {
            if (code != null && _medicineByCode.TryGetValue(code, out var byCode)) return byCode;
            if (name != null && _medicineByName.TryGetValue(Norm(name), out var byName)) return byName;
            return null;
        }

        // ================= Kho =================
        private void Batches()
        {
            Each(Collection("inventory-stock"), b =>
            {
                var med = FindMedicine(S(b, "id"), S(b, "name"));
                var number = S(b, "batch");
                if (med == null || number == null || ParseDateTime(S(b, "expiry")) is not { } expiry) return;
                if (_batchByMedicine.ContainsKey((med.Value, Norm(number)))) return;
                var onHand = Math.Max(0, Int(b, "quantity"));
                var id = NextId("medicine_batches");
                _t["medicine_batches"].Add(id, med, null, Trunc(number, 60), null, expiry, Math.Max(0, D(b, "price") ?? _medicineCost.GetValueOrDefault(med.Value)),
                    Math.Max(onHand, 1), onHand, DateTime.Now);
                _batchByMedicine[(med.Value, Norm(number))] = id;
                _firstBatchOfMedicine.TryAdd(med.Value, id);
            });
        }

        private long? FindBatch(long? medicine, string? number)
        {
            if (medicine == null) return null;
            if (number != null && _batchByMedicine.TryGetValue((medicine.Value, Norm(number)), out var id)) return id;
            return null;
        }

        private void PurchaseOrders()
        {
            var codes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Each(Collection("inventory-receipts"), r =>
            {
                var code = S(r, "id");
                var supplier = S(r, "supplier") is { } sn ? FindSupplier(sn) : null;
                var creator = FindUserByName(S(r, "employee")) ?? _adminUser;
                if (code == null || supplier == null || creator == null || !codes.Add(code)) return;
                var status = S(r, "status") switch { "Đã nhập kho" => "RECEIVED", "Chờ xác nhận" => "ORDERED", "Đã hủy" => "CANCELLED", _ => "DRAFT" };
                var date = ParseDateTime(S(r, "date")) ?? DateTime.Now;
                var qty = Int(r, "quantity");
                var cost = Math.Max(0, D(r, "price") ?? 0);
                var id = NextId("purchase_orders");
                _t["purchase_orders"].Add(id, Trunc(code, 40), supplier, creator, date, status, Math.Max(0, qty) * cost, null, status == "RECEIVED" ? date : null);
                var med = FindMedicine(null, S(r, "medicine"));
                if (med != null && qty > 0)
                    _t["purchase_order_items"].Add(NextId("purchase_order_items"), id, med, Trunc(S(r, "batch"), 60), ParseDateTime(S(r, "expiry")), qty, cost,
                        FindBatch(med, S(r, "batch")));
            });
        }

        private void StockMovements()
        {
            void Move(long? batch, string type, int change, string refType, string? note, string? employee, string? date)
            {
                if (batch == null || change == 0) return;
                _t["stock_movements"].Add(NextId("stock_movements"), batch, type, change, refType, Trunc(note, 300), FindUserByName(employee), ParseDateTime(date) ?? DateTime.Now);
            }
            Each(Collection("inventory-receipts"), r =>
            {
                if (S(r, "status") == "Đã nhập kho")
                    Move(FindBatch(FindMedicine(null, S(r, "medicine")), S(r, "batch")), "PURCHASE", Math.Abs(Int(r, "quantity")), "PHIEU_NHAP", S(r, "id"), S(r, "employee"), S(r, "date"));
            });
            Each(Collection("inventory-issues"), i =>
            {
                if (S(i, "status") != "Đã duyệt") return;
                var reason = Norm(S(i, "reason"));
                var type = reason.Contains("hết hạn") ? "EXPIRED" : Regex.IsMatch(reason, "hỏng|vỡ|hư") ? "DAMAGED" : "ADJUSTMENT";
                Move(FindBatch(FindMedicine(null, S(i, "medicine")), S(i, "batch")), type, -Math.Abs(Int(i, "quantity")), "PHIEU_XUAT", $"{S(i, "id")}: {S(i, "reason")}", S(i, "employee"), S(i, "date"));
            });
            Each(Collection("inventory-stocktakes"), k =>
            {
                if (S(k, "status") != "Đã duyệt") return;
                var med = FindMedicine(null, S(k, "medicine"));
                Move(med != null && _firstBatchOfMedicine.TryGetValue(med.Value, out var b) ? b : null, "ADJUSTMENT", Int(k, "actual") - Int(k, "system"),
                    "KIEM_KE", $"{S(k, "id")}: {S(k, "reason")}", S(k, "employee"), S(k, "date"));
            });
            Each(Collection("returns"), r =>
            {
                if (S(r, "status") != "Đã duyệt") return;
                var med = FindMedicine(null, S(r, "medicine"));
                Move(med != null && _firstBatchOfMedicine.TryGetValue(med.Value, out var b) ? b : null, "RETURN", Math.Abs(Int(r, "quantity")),
                    "TRA_HANG", $"{S(r, "id")} ({S(r, "invoiceId")}): {S(r, "reason")}", S(r, "employee"), S(r, "date"));
            });
        }

        // ================= Khuyến mãi =================
        private void Promotions()
        {
            Each(Collection("promotions"), p =>
            {
                var code = S(p, "code")?.ToUpperInvariant();
                var value = D(p, "value") ?? 0;
                if (code == null || value <= 0 || _promotionByCode.ContainsKey(code)) return;
                var type = S(p, "type") == "Số tiền cố định" ? "AMOUNT" : "PERCENT";
                if (type == "PERCENT") value = Math.Min(value, 100);
                var start = ParseDateTime(S(p, "start")) ?? DateTime.Today;
                var end = ParseDateTime(S(p, "end")) ?? start.AddDays(30);
                if (end <= start) end = start.AddDays(1);
                var productIds = p["productIds"] is JsonArray arr ? arr.Select(x => x?.ToString()).Where(x => x != null).ToList() : new List<string?>();
                var id = NextId("promotions");
                var limit = Int(p, "limit");
                _t["promotions"].Add(id, Trunc(code, 40), Trunc(S(p, "name") ?? code, 200), type, value, D(p, "maximum") is > 0 and var mx ? mx : null,
                    Math.Max(0, D(p, "minimum") ?? 0), start, end, limit > 0 ? limit : null, Math.Max(0, Int(p, "used")), productIds.Count > 0 ? 0 : 1,
                    Json(new { applies = S(p, "applies"), perCustomer = Int(p, "perCustomer"), status = S(p, "status") }), S(p, "status") == "Đang hoạt động" ? 1 : 0);
                _promotionByCode[code] = id;
                foreach (var med in productIds.Select(x => FindMedicine(x, null)).Where(x => x != null).Distinct())
                    _t["promotion_medicines"].Add(id, med);
            });
        }

        // ================= Bán hàng =================
        private static string PaymentMethod(string? method) => Norm(method) switch
        {
            "chuyển khoản" => "BANK_TRANSFER", "thanh toán qr" or "qr" or "ví điện tử" => "E_WALLET", "cod" => "COD", "thẻ" or "thẻ ngân hàng" => "CARD", _ => "CASH",
        };

        /// <summary>Ghi đơn: chỉnh tiền cho thỏa total = subtotal − discount + shipping (đều ≥ 0).</summary>
        private void AddOrder(string code, string channel, long? customer, long? creator, long? promotion, DateTime date, decimal subtotal, decimal shipping,
            decimal total, string status, string payStatus, JsonText? address, string? note, List<(long Medicine, int Qty, decimal Price)> items, string? method, string? txn)
        {
            subtotal = Math.Round(Math.Max(0, subtotal), 2); shipping = Math.Round(Math.Max(0, shipping), 2); total = Math.Round(Math.Max(0, total), 2);
            var discount = subtotal + shipping - total;
            if (discount < 0)
            {
                discount = 0;
                if (total >= shipping) subtotal = total - shipping; else { shipping = total; subtotal = 0; }
            }
            var id = NextId("orders");
            _t["orders"].Add(id, Trunc(code, 40), channel, customer, creator, promotion, date, subtotal, discount, shipping, total, status, payStatus, address, Trunc(note, 500));
            _invoiceCodes.Add(code);
            foreach (var (med, qty, price) in items)
                _t["order_items"].Add(NextId("order_items"), id, med, qty, Math.Max(0, price), _medicineCost.GetValueOrDefault(med));
            if (payStatus == "PAID" && total > 0)
                _t["payments"].Add(NextId("payments"), id, PaymentMethod(method), total, Trunc(txn, 100), date);
        }

        /// <summary>Đơn trong collection "orders": đơn online và đơn bán tại quầy qua API.</summary>
        private void OnlineOrders()
        {
            Each(Collection("orders"), o =>
            {
                var code = S(o, "invoiceId") ?? S(o, "id");
                if (code == null || _invoiceCodes.Contains(code)) return;
                var items = new List<(long, int, decimal)>();
                foreach (var it in (o["items"] as JsonArray ?? new JsonArray()).OfType<JsonObject>())
                    if (FindMedicine(S(it, "productId"), S(it, "name")) is { } med && Int(it, "quantity") > 0)
                        items.Add((med, Int(it, "quantity"), D(it, "unitPrice") ?? 0));
                var status = S(o, "orderStatus") switch
                {
                    "Đã tiếp nhận" or "Đã xác nhận" => "CONFIRMED", "Đang giao hàng" or "Đang giao" => "SHIPPING", "Hoàn tất" or "Đã giao" => "COMPLETED",
                    "Đã hủy" => "CANCELLED", "Đã trả hàng" or "Hoàn trả" => "RETURNED", _ => "PENDING",
                };
                var pay = S(o, "paymentStatus") switch { "Đã thanh toán" => "PAID", "Đã hoàn tiền" => "REFUNDED", _ => "UNPAID" };
                // Bán tại quầy (/api/pos/checkout) cũng lưu vào "orders": có nhân viên bán, ghi chú "Bán tại quầy", khách lẻ mã KL-
                var pos = S(o, "employee") != null || (S(o, "note") ?? "").StartsWith("Bán tại quầy") || (S(o, "customerId") ?? "").StartsWith("KL");
                AddOrder(code, pos ? "POS" : "ONLINE", FindCustomer(S(o, "customerId"), S(o, "phone"), S(o, "customerName")), pos ? FindUserByName(S(o, "employee")) : null,
                    S(o, "promotionCode") is { } pc && _promotionByCode.TryGetValue(pc, out var promo) ? promo : null,
                    ParseDateTime(S(o, "createdAt")) ?? DateTime.Now, D(o, "subtotal") ?? 0, (D(o, "shippingFee") ?? 0) + (D(o, "surcharge") ?? 0), D(o, "total") ?? 0,
                    status, pay, Json(new { receiver = S(o, "customerName"), phone = S(o, "phone"), address = S(o, "address"), orderId = S(o, "id") }),
                    S(o, "note"), items, S(o, "paymentMethod"), S(o, "transactionId"));
            });
        }

        private void Invoices()
        {
            Each(Collection("invoices"), inv =>
            {
                var code = S(inv, "id");
                if (code == null || _invoiceCodes.Contains(code)) return;
                var items = new List<(long, int, decimal)>();
                decimal subtotal = 0, discount = 0;
                foreach (var it in (inv["items"] as JsonArray ?? new JsonArray()).OfType<JsonObject>())
                {
                    var qty = Int(it, "quantity"); var price = Math.Max(0, D(it, "price") ?? 0);
                    if (qty <= 0 || FindMedicine(S(it, "id"), S(it, "name")) is not { } med) continue;
                    items.Add((med, qty, price));
                    subtotal += qty * price;
                    discount += Math.Round(qty * price * Math.Clamp(D(it, "discount") ?? 0, 0, 100) / 100, 2);
                }
                var (status, pay) = S(inv, "status") switch
                {
                    "Đã thanh toán" => ("COMPLETED", "PAID"), "Đã hoàn tiền" => ("RETURNED", "REFUNDED"), "Đã hủy" => ("CANCELLED", "UNPAID"), _ => ("PENDING", "UNPAID"),
                };
                AddOrder(code, "POS", FindCustomer(null, S(inv, "phone"), S(inv, "customer")), FindUserByName(S(inv, "employee")), null,
                    ParseDateTime($"{S(inv, "date")} {S(inv, "time")}") ?? DateTime.Now, subtotal, 0, subtotal - discount, status, pay, null, null, items, S(inv, "payment"), null);
            });
        }

        // ================= Tương tác =================
        private void Chat()
        {
            var messages = Collection("live-chat");
            if (messages.Count == 0) return;
            var fallbackCustomer = _customerByUser.Values.Cast<long?>().FirstOrDefault() ?? (_t["customers"].Rows.Count > 0 ? 1 : null);
            // Mỗi khách hàng (customerId) với một dược sĩ tư vấn (doctorId) là một cuộc trò chuyện
            foreach (var group in messages.GroupBy(m => (Customer: S(m, "customerId") ?? "", Doctor: S(m, "doctorId") ?? "")))
            {
                var customer = _userBySource.TryGetValue(group.Key.Customer, out var cu) && _customerByUser.TryGetValue(cu, out var cid) ? cid : fallbackCustomer;
                var doctor = _doctorBySource.TryGetValue(group.Key.Doctor, out var d) ? d : _t["doctors"].Rows.Count > 0 ? 1 : (long?)null;
                if (customer == null || doctor == null) continue;
                var conv = NextId("chat_conversations");
                var list = group.ToList();
                _t["chat_conversations"].Add(conv, "DOCTOR", customer, doctor, "OPEN", TimeToday(S(list[0], "time")));
                Each(list, m =>
                {
                    var sender = S(m, "sender") switch { "doctor" => "DOCTOR", "bot" => "BOT", _ => "CUSTOMER" };
                    var image = B(m, "image");
                    var text = S(m, "text") ?? (image ? "[Hình ảnh]" : null);
                    if (text == null) return;
                    _t["chat_messages"].Add(NextId("chat_messages"), conv, sender, text, image ? Json(new { image = true }) : null, 1, TimeToday(S(m, "time")));
                });
            }
        }

        private void Notifications()
        {
            Each(Collection("notices"), n =>
            {
                var user = S(n, "customerId") is { } cid && _userBySource.TryGetValue(cid, out var u) ? u : _adminUser;
                var title = S(n, "title") ?? S(n, "type");
                if (user == null || title == null) return;
                var type = S(n, "type") ?? "";
                var code = type switch
                {
                    "Thuốc sắp hết hàng" => "LOW_STOCK", "Thuốc sắp hết hạn" or "Thuốc đã hết hạn" => "EXPIRING",
                    _ when type.Contains("Đơn hàng") || type.Contains("Hóa đơn") || type.Contains("Thanh toán") => "ORDER_STATUS",
                    _ when type.Contains("khuyến mãi", StringComparison.OrdinalIgnoreCase) => "PROMOTION",
                    _ when type.Contains("Chat") || type.Contains("bác sĩ") => "CHAT",
                    _ => "SYSTEM",
                };
                _t["notifications"].Add(NextId("notifications"), user, code, Trunc(title, 200), Trunc(S(n, "description"), 1000),
                    Json(new { type, record = S(n, "record"), detail = S(n, "detail"), icon = S(n, "icon"), tone = S(n, "tone"), audience = S(n, "audience"), customerId = S(n, "customerId") }),
                    B(n, "read") ? 1 : 0, ParseDateTime(S(n, "date")) ?? DateTime.Now);
            });
        }
    }
}
