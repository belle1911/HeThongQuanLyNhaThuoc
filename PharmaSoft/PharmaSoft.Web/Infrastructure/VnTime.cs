using System.Globalization;

namespace PharmaSoft.Web.Infrastructure;

/// <summary>Giờ Việt Nam (UTC+7), dùng chung để server chạy trong Docker (UTC) vẫn ghi đúng ngày giờ.</summary>
public static class VnTime
{
    private static readonly TimeZoneInfo Zone = Find();

    private static TimeZoneInfo Find()
    {
        foreach (var id in new[] { "Asia/Ho_Chi_Minh", "SE Asia Standard Time" })
        {
            try { return TimeZoneInfo.FindSystemTimeZoneById(id); } catch (TimeZoneNotFoundException) { } catch (InvalidTimeZoneException) { }
        }
        return TimeZoneInfo.CreateCustomTimeZone("UTC+7", TimeSpan.FromHours(7), "UTC+7", "UTC+7");
    }

    public static DateTime Now => TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, Zone);
    public static DateTime Today => Now.Date;

    /// <summary>dd/MM/yyyy</summary>
    public static string Date(DateTime d) => d.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture);

    /// <summary>HH:mm:ss dd/MM/yyyy — cùng định dạng giao diện dùng cho thời điểm tạo đơn.</summary>
    public static string Stamp(DateTime d) => d.ToString("HH:mm:ss dd/MM/yyyy", CultureInfo.InvariantCulture);

    /// <summary>Đọc ngày dạng d/M/yyyy (có thể kèm giờ). Trả về null nếu không đọc được (vd: "Không áp dụng").</summary>
    public static DateTime? ParseVnDate(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var m = System.Text.RegularExpressions.Regex.Match(value, @"(\d{1,2})/(\d{1,2})/(\d{4})");
        if (!m.Success) return null;
        try { return new DateTime(int.Parse(m.Groups[3].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[1].Value)); }
        catch (ArgumentOutOfRangeException) { return null; }
    }
}
