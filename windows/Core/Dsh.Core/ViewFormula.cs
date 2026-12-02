using System.Globalization;

namespace Dsh.Core;

/// <summary>
/// show_view 蓝图公式求值器（移植 deep-view 0.1.2 core/formula.js）：
/// 支持算术/比较/逻辑/三目运算符与 12 个安全内建函数（min/max/abs/floor/ceil/sqrt/pow/round/clamp/fixed/format/percent），
/// 无属性访问、赋值与循环，表达式深度上限 64。
/// </summary>
public static class ViewFormula
{
    public sealed class FormulaException(string message) : Exception(message);

    private const int MaxDepth = 64;

    public static object Evaluate(string expr, IReadOnlyDictionary<string, object> env)
    {
        var tokens = Tokenize(expr);
        var pos = 0;
        var val = ParseTernary(tokens, ref pos, env, 0);
        if (pos != tokens.Count) throw new FormulaException($"unexpected token '{tokens[pos].Text}'");
        return val;
    }

    public static double ToNumber(object? value) => value switch
    {
        double d => d,
        int i => i,
        long l => l,
        bool b => b ? 1.0 : 0.0,
        string s when double.TryParse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) => parsed,
        _ => throw new FormulaException($"not a number: {value}")
    };

    public static bool ToBool(object? value) => value switch
    {
        bool b => b,
        double d => d != 0.0 && !double.IsNaN(d),
        string s => s.Length > 0,
        null => false,
        _ => true
    };

    public static string FormatValue(object? value) => value switch
    {
        null => "",
        string s => s,
        bool b => b ? "true" : "false",
        double d => double.IsFinite(d) ? d.ToString("G", CultureInfo.InvariantCulture) : "—",
        _ => value.ToString() ?? ""
    };

    private enum TokKind { Number, String, Ident, Op }
    private readonly record struct Tok(TokKind Kind, string Text);

    private static List<Tok> Tokenize(string src)
    {
        var list = new List<Tok>();
        var i = 0;
        while (i < src.Length)
        {
            if (char.IsWhiteSpace(src[i])) { i++; continue; }
            if (src[i] is '"' or '\'')
            {
                var quote = src[i++];
                var sb = new System.Text.StringBuilder();
                while (i < src.Length && src[i] != quote)
                {
                    if (src[i] == '\\' && i + 1 < src.Length) { i++; sb.Append(src[i++]); }
                    else sb.Append(src[i++]);
                }
                if (i >= src.Length) throw new FormulaException("unterminated string");
                i++;
                list.Add(new Tok(TokKind.String, sb.ToString()));
                continue;
            }
            if (char.IsAsciiDigit(src[i]) || (src[i] == '.' && i + 1 < src.Length && char.IsAsciiDigit(src[i + 1])))
            {
                var start = i;
                while (i < src.Length && (char.IsAsciiDigit(src[i]) || src[i] == '.')) i++;
                if (i < src.Length && src[i] is 'e' or 'E')
                {
                    i++;
                    if (i < src.Length && src[i] is '+' or '-') i++;
                    while (i < src.Length && char.IsAsciiDigit(src[i])) i++;
                }
                list.Add(new Tok(TokKind.Number, src[start..i]));
                continue;
            }
            if (char.IsAsciiLetter(src[i]) || src[i] == '_')
            {
                var start = i;
                while (i < src.Length && (char.IsAsciiLetterOrDigit(src[i]) || src[i] == '_')) i++;
                list.Add(new Tok(TokKind.Ident, src[start..i]));
                continue;
            }
            if (i + 1 < src.Length)
            {
                var two = src.Substring(i, 2);
                if (two is "==" or "!=" or "<=" or ">=" or "&&" or "||")
                {
                    list.Add(new Tok(TokKind.Op, two));
                    i += 2;
                    continue;
                }
            }
            var one = src[i].ToString();
            if ("+-*/%<>!?:(),".Contains(src[i]))
            {
                list.Add(new Tok(TokKind.Op, one));
                i++;
                continue;
            }
            throw new FormulaException($"unexpected char '{src[i]}'");
        }
        return list;
    }

    private static object ParseTernary(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        if (depth > MaxDepth) throw new FormulaException("expression too deep");
        var cond = ParseOr(t, ref p, env, depth + 1);
        if (MatchOp(t, ref p, "?"))
        {
            var yes = ParseTernary(t, ref p, env, depth + 1);
            ExpectOp(t, ref p, ":");
            var no = ParseTernary(t, ref p, env, depth + 1);
            return ToBool(cond) ? yes : no;
        }
        return cond;
    }

    private static object ParseOr(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        var left = ParseAnd(t, ref p, env, depth + 1);
        while (MatchOp(t, ref p, "||"))
        {
            var right = ParseAnd(t, ref p, env, depth + 1);
            left = ToBool(left) ? left : right;
        }
        return left;
    }

    private static object ParseAnd(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        var left = ParseEq(t, ref p, env, depth + 1);
        while (MatchOp(t, ref p, "&&"))
        {
            var right = ParseEq(t, ref p, env, depth + 1);
            left = ToBool(left) ? right : left;
        }
        return left;
    }

    private static object ParseEq(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        var left = ParseRel(t, ref p, env, depth + 1);
        while (p < t.Count && t[p].Kind == TokKind.Op && t[p].Text is "==" or "!=")
        {
            var op = t[p++].Text;
            var right = ParseRel(t, ref p, env, depth + 1);
            var eq = Equals(left, right);
            left = op == "==" ? eq : !eq;
        }
        return left;
    }

    private static object ParseRel(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        var left = ParseAdd(t, ref p, env, depth + 1);
        while (p < t.Count && t[p].Kind == TokKind.Op && t[p].Text is "<" or "<=" or ">" or ">=")
        {
            var op = t[p++].Text;
            var right = ParseAdd(t, ref p, env, depth + 1);
            var a = ToNumber(left);
            var b = ToNumber(right);
            left = op switch
            {
                "<" => a < b,
                "<=" => a <= b,
                ">" => a > b,
                _ => a >= b
            };
        }
        return left;
    }

    private static object ParseAdd(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        var left = ParseMul(t, ref p, env, depth + 1);
        while (p < t.Count && t[p].Kind == TokKind.Op && t[p].Text is "+" or "-")
        {
            var op = t[p++].Text;
            var right = ParseMul(t, ref p, env, depth + 1);
            if (op == "+" && (left is string || right is string))
            {
                left = FormatValue(left) + FormatValue(right);
            }
            else
            {
                left = op == "+" ? ToNumber(left) + ToNumber(right) : ToNumber(left) - ToNumber(right);
            }
        }
        return left;
    }

    private static object ParseMul(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        var left = ParseUnary(t, ref p, env, depth + 1);
        while (p < t.Count && t[p].Kind == TokKind.Op && t[p].Text is "*" or "/" or "%")
        {
            var op = t[p++].Text;
            var right = ParseUnary(t, ref p, env, depth + 1);
            var a = ToNumber(left);
            var b = ToNumber(right);
            left = op switch
            {
                "*" => a * b,
                "/" => b == 0 ? double.NaN : a / b,
                _ => b == 0 ? double.NaN : a % b
            };
        }
        return left;
    }

    private static object ParseUnary(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        if (MatchOp(t, ref p, "-")) return -ToNumber(ParseUnary(t, ref p, env, depth + 1));
        if (MatchOp(t, ref p, "+")) return ToNumber(ParseUnary(t, ref p, env, depth + 1));
        if (MatchOp(t, ref p, "!")) return !ToBool(ParseUnary(t, ref p, env, depth + 1));
        return ParsePrimary(t, ref p, env, depth + 1);
    }

    private static object ParsePrimary(List<Tok> t, ref int p, IReadOnlyDictionary<string, object> env, int depth)
    {
        if (depth > MaxDepth || p >= t.Count) throw new FormulaException("unexpected end of expression");
        var tok = t[p++];
        if (tok.Kind == TokKind.Number)
        {
            return double.Parse(tok.Text, NumberStyles.Float, CultureInfo.InvariantCulture);
        }
        if (tok.Kind == TokKind.String) return tok.Text;
        if (tok.Kind == TokKind.Op && tok.Text == "(")
        {
            var val = ParseTernary(t, ref p, env, depth + 1);
            ExpectOp(t, ref p, ")");
            return val;
        }
        if (tok.Kind == TokKind.Ident)
        {
            if (tok.Text == "true") return true;
            if (tok.Text == "false") return false;
            if (MatchOp(t, ref p, "("))
            {
                var args = new List<object>();
                if (!MatchOp(t, ref p, ")"))
                {
                    do { args.Add(ParseTernary(t, ref p, env, depth + 1)); } while (MatchOp(t, ref p, ","));
                    ExpectOp(t, ref p, ")");
                }
                return InvokeFn(tok.Text, args);
            }
            return env.TryGetValue(tok.Text, out var val) ? val : 0.0;
        }
        throw new FormulaException($"unexpected token '{tok.Text}'");
    }

    private static object InvokeFn(string name, List<object> args)
    {
        static int Digits(List<object> a, int idx) =>
            idx < a.Count ? Math.Clamp((int)Math.Floor(ToNumber(a[idx])), 0, 10) : 0;

        return name switch
        {
            "min" when args.Count >= 1 => args.Select(ToNumber).Min(),
            "max" when args.Count >= 1 => args.Select(ToNumber).Max(),
            "abs" when args.Count == 1 => Math.Abs(ToNumber(args[0])),
            "floor" when args.Count == 1 => Math.Floor(ToNumber(args[0])),
            "ceil" when args.Count == 1 => Math.Ceiling(ToNumber(args[0])),
            "sqrt" when args.Count == 1 => Math.Sqrt(ToNumber(args[0])),
            "pow" when args.Count == 2 => Math.Pow(ToNumber(args[0]), ToNumber(args[1])),
            "round" when args.Count is 1 or 2 => Math.Round(ToNumber(args[0]), Digits(args, 1), MidpointRounding.AwayFromZero),
            "clamp" when args.Count == 3 => Math.Clamp(ToNumber(args[0]), ToNumber(args[1]), ToNumber(args[2])),
            "fixed" when args.Count is 1 or 2 => Math.Round(ToNumber(args[0]), Digits(args, 1), MidpointRounding.AwayFromZero).ToString($"F{Digits(args, 1)}", CultureInfo.InvariantCulture),
            "format" when args.Count is 1 or 2 => Math.Round(ToNumber(args[0]), Digits(args, 1), MidpointRounding.AwayFromZero).ToString($"N{Digits(args, 1)}", CultureInfo.InvariantCulture),
            "percent" when args.Count is 1 or 2 => Math.Round(ToNumber(args[0]) * 100.0, Digits(args, 1), MidpointRounding.AwayFromZero).ToString($"N{Digits(args, 1)}", CultureInfo.InvariantCulture) + "%",
            _ => throw new FormulaException($"unknown function or arity: {name}({args.Count})")
        };
    }

    private static bool MatchOp(List<Tok> t, ref int p, string op)
    {
        if (p < t.Count && t[p].Kind == TokKind.Op && t[p].Text == op) { p++; return true; }
        return false;
    }

    private static void ExpectOp(List<Tok> t, ref int p, string op)
    {
        if (!MatchOp(t, ref p, op)) throw new FormulaException($"expected '{op}'");
    }
}
