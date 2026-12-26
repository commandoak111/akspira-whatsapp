using Akspira.WhatsApp.Api.Auth;
using Akspira.WhatsApp.Api.Hubs;
using Akspira.WhatsApp.Api.Services;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;
using System.Text;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllers();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();
builder.Services.AddSignalR();
builder.Services.AddHttpClient<IMetaWhatsAppClient, MetaWhatsAppClient>();
builder.Services.AddScoped<ITenantContext, TenantContext>();
builder.Services.AddScoped<IFlowEngine, FlowEngine>();
// Hangfire: enable after Postgres connection is configured (see Jobs/README in docs/architecture.md)
// builder.Services.AddHangfire(cfg => cfg.UsePostgreSqlStorage(builder.Configuration.GetConnectionString("Postgres")));
// builder.Services.AddHangfireServer();

var jwtKey = builder.Configuration["Jwt:Key"] ?? throw new InvalidOperationException("Jwt:Key missing (set via user-secrets/env)");
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(o => o.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuer = true, ValidateAudience = true, ValidateLifetime = true,
        ValidateIssuerSigningKey = true,
        ValidIssuer = builder.Configuration["Jwt:Issuer"],
        ValidAudience = builder.Configuration["Jwt:Audience"],
        IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtKey))
    });
builder.Services.AddAuthorization(o =>
{
    o.AddPolicy("OwnerOnly", p => p.RequireRole(Roles.Owner));
    o.AddPolicy("Staff", p => p.RequireRole(Roles.Owner, Roles.Admin, Roles.Agent));
});

var app = builder.Build();
if (app.Environment.IsDevelopment()) { app.UseSwagger(); app.UseSwaggerUI(); }
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();
app.MapHub<InboxHub>("/hubs/inbox");
app.MapGet("/health", () => Results.Ok(new { status = "ok", service = "akspira-whatsapp-api" }));
app.Run();
