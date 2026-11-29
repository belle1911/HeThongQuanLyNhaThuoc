using PharmaSoft.Web.Data.Relational;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Bộ gộp đồng bộ: lưu dồn dập chỉ đồng bộ ít lần, không chạy chồng, lần lưu cuối luôn được đồng bộ.</summary>
public class SyncSchedulerTests
{
    private static readonly TimeSpan Delay = TimeSpan.FromMilliseconds(50);

    [Fact]
    public async Task RapidRequests_AreCoalesced()
    {
        var runs = 0;
        using var s = new SyncScheduler(() => { Interlocked.Increment(ref runs); return Task.CompletedTask; }, Delay, _ => { });
        for (var i = 0; i < 10; i++) s.Request();
        await s.WaitIdleAsync();
        Assert.InRange(runs, 1, 2);
    }

    [Fact]
    public async Task RequestDuringWork_RunsAgainAfterward()
    {
        var runs = 0;
        using var s = new SyncScheduler(async () => { Interlocked.Increment(ref runs); await Task.Delay(150); }, Delay, _ => { });
        s.Request();
        await Task.Delay(100);           // lần 1 đang chạy
        s.Request();                     // lần lưu mới trong lúc đang đồng bộ
        await s.WaitIdleAsync();
        Assert.Equal(2, runs);
    }

    [Fact]
    public async Task WorkError_IsReported_AndNextRequestStillRuns()
    {
        var runs = 0; Exception? reported = null;
        using var s = new SyncScheduler(() =>
        {
            if (Interlocked.Increment(ref runs) == 1) throw new InvalidOperationException("ORA-lỗi thử");
            return Task.CompletedTask;
        }, Delay, ex => reported = ex);
        s.Request();
        await s.WaitIdleAsync();
        Assert.IsType<InvalidOperationException>(reported);
        s.Request();
        await s.WaitIdleAsync();
        Assert.Equal(2, runs);
    }

    [Fact]
    public async Task Work_NeverRunsConcurrently()
    {
        var active = 0; var maxActive = 0;
        using var s = new SyncScheduler(async () =>
        {
            var now = Interlocked.Increment(ref active);
            maxActive = Math.Max(maxActive, now);
            await Task.Delay(30);
            Interlocked.Decrement(ref active);
        }, TimeSpan.FromMilliseconds(5), _ => { });
        for (var i = 0; i < 30; i++) { s.Request(); await Task.Delay(7); }
        await s.WaitIdleAsync();
        Assert.Equal(1, maxActive);
    }
}
