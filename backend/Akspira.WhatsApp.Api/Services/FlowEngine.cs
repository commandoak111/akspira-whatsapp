namespace Akspira.WhatsApp.Api.Services;
public interface IFlowEngine { string? MatchReply(string inboundText); }
/// Keyword stub mirroring demo: hi/price/book/location. Production: load active Flow.DefinitionJson per project,
/// state machine per contact (name -> treatment -> datetime), 24h window + opt-out (STOP) enforcement.
public sealed class FlowEngine : IFlowEngine
{
    public string? MatchReply(string inboundText) => inboundText.Trim().ToLowerInvariant() switch
    {
        "hi" or "hello" or "vanakkam" or "menu" => "Vanakkam! Price List / Book Appointment / Location & Timings — button tap pannunga.",
        "price" => "Cleaning Rs.999, Filling Rs.1,500 onwards, Root Canal Rs.4,500 onwards (sample).",
        "book" => "Super nga! Unga peru type pannunga please.",
        "location" => "Anna Nagar, Chennai. Timings 10 AM-8 PM, Sunday holiday (sample).",
        "stop" => "Opted out. No more messages.",
        _ => null
    };
}
