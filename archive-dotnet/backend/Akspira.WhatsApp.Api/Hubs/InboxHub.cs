using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
namespace Akspira.WhatsApp.Api.Hubs;
/// Live inbox: server pushes NewMessage / MessageStatus to group "project:{id}" only (isolation).
[Authorize]
public sealed class InboxHub : Hub
{
    public async Task JoinProject(string projectId)
    {
        // TODO: verify caller claim project_id == projectId or Owner role before joining.
        await Groups.AddToGroupAsync(Context.ConnectionId, $"project:{projectId}");
    }
}
