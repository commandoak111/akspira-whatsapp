using Akspira.WhatsApp.Api.Auth;
using Akspira.WhatsApp.Api.Models;
using Microsoft.EntityFrameworkCore;
namespace Akspira.WhatsApp.Api.Data;
/// EF Core context stub. Global query filters enforce tenant isolation on every TenantEntity.
public sealed class AppDbContext(DbContextOptions<AppDbContext> options, ITenantContext tenant) : DbContext(options)
{
    public DbSet<Client> Clients => Set<Client>();
    public DbSet<Project> Projects => Set<Project>();
    public DbSet<Contact> Contacts => Set<Contact>();
    public DbSet<Message> Messages => Set<Message>();
    public DbSet<Template> Templates => Set<Template>();
    public DbSet<Flow> Flows => Set<Flow>();
    public DbSet<Campaign> Campaigns => Set<Campaign>();
    public DbSet<WalletAccount> Wallets => Set<WalletAccount>();
    public DbSet<WalletTransaction> WalletTransactions => Set<WalletTransaction>();
    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<Contact>().HasQueryFilter(e => e.ProjectId == tenant.ProjectId);
        b.Entity<Message>().HasQueryFilter(e => e.ProjectId == tenant.ProjectId);
        b.Entity<Template>().HasQueryFilter(e => e.ProjectId == tenant.ProjectId);
        b.Entity<Flow>().HasQueryFilter(e => e.ProjectId == tenant.ProjectId);
        b.Entity<Campaign>().HasQueryFilter(e => e.ProjectId == tenant.ProjectId);
        // TODO: indexes (ProjectId, WaId unique), (ProjectId, CreatedAt), jsonb flow definition, arrays tags.
    }
}
