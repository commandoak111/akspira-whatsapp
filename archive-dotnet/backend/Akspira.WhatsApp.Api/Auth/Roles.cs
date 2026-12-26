namespace Akspira.WhatsApp.Api.Auth;
public static class Roles
{
    public const string Owner = "Owner";   // Karuna / agency owner: all clients
    public const string Admin = "Admin";   // client admin: own project only
    public const string Agent = "Agent";   // client staff: inbox/contacts own project
    public const string Viewer = "Viewer"; // reports only
}
