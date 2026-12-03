namespace SkynetDispatch.Server.Services.Operations;

public record Result(int Code, object? Body = null)
{
    public bool Ok => Code < 400;

    public static Result Done(object? body = null) => new(200, body);

    public static Result Fail(int code, string error) => new(code, new { error });

    public static Result Invalid(object errors) => new(400, new { error = "Validation failed", errors });
}
