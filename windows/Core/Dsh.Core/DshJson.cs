using System.Globalization;
using System.Text;

namespace Dsh.Core;

/// <summary>
/// 严格 RFC 8259 JSON 值模型（与 Kotlin Json.kt 与 Swift Json.swift 对齐）：
/// 保留对象键插入顺序与数字原文（如 revision），拒绝前导零、尾随字符、未转义控制字符与超过 512 层嵌套。
/// </summary>
public abstract record DshJsonValue
{
    public DshJsonObject? AsObject => this is DshJsonObject o ? o : null;
    public IReadOnlyList<DshJsonValue>? AsArray => this is DshJsonArray a ? a.Items : null;
    public string? AsString => this is DshJsonString s ? s.Value : null;
    public bool? AsBool => this is DshJsonBool b ? b.Value : null;
    public string? AsNumberRaw => this is DshJsonNumber n ? n.Raw : null;
    public bool IsNull => this is DshJsonNull;
}

public sealed record DshJsonNull : DshJsonValue
{
    public static readonly DshJsonNull Instance = new();
    private DshJsonNull() { }
}

public sealed record DshJsonBool(bool Value) : DshJsonValue;

public sealed record DshJsonNumber(string Raw) : DshJsonValue
{
    public int? AsInt => int.TryParse(Raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : null;
    public long? AsLong => long.TryParse(Raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : null;
    public double? AsDouble => double.TryParse(Raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : null;
}

public sealed record DshJsonString(string Value) : DshJsonValue;

public sealed record DshJsonArray(IReadOnlyList<DshJsonValue> Items) : DshJsonValue
{
    public bool Equals(DshJsonArray? other)
    {
        if (other is null) return false;
        if (ReferenceEquals(this, other)) return true;
        if (Items.Count != other.Items.Count) return false;
        for (var i = 0; i < Items.Count; i++)
        {
            if (!Equals(Items[i], other.Items[i])) return false;
        }
        return true;
    }

    public override int GetHashCode()
    {
        var hc = new HashCode();
        foreach (var item in Items) hc.Add(item);
        return hc.ToHashCode();
    }
}

/// <summary>
/// 保序 JSON 对象：迭代与编码保持插入顺序；相等比较按字典键值语义。
/// </summary>
public sealed record DshJsonObject : DshJsonValue
{
    private readonly List<KeyValuePair<string, DshJsonValue>> _entries;
    private readonly Dictionary<string, int> _index;

    public DshJsonObject(IEnumerable<KeyValuePair<string, DshJsonValue>> entries)
    {
        _entries = [];
        _index = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var kv in entries)
        {
            if (_index.TryGetValue(kv.Key, out var existing))
            {
                _entries[existing] = kv;
            }
            else
            {
                _index[kv.Key] = _entries.Count;
                _entries.Add(kv);
            }
        }
    }

    public IReadOnlyList<KeyValuePair<string, DshJsonValue>> Entries => _entries;
    public IEnumerable<string> Keys => _entries.Select(e => e.Key);
    public int Count => _entries.Count;

    public bool ContainsKey(string key) => _index.ContainsKey(key);

    public DshJsonValue? this[string key] =>
        _index.TryGetValue(key, out var idx) ? _entries[idx].Value : null;

    public bool TryGetValue(string key, out DshJsonValue value)
    {
        if (_index.TryGetValue(key, out var idx))
        {
            value = _entries[idx].Value;
            return true;
        }
        value = DshJsonNull.Instance;
        return false;
    }

    public string? GetString(string key) => this[key]?.AsString;

    public string? GetNonEmptyString(string key)
    {
        var s = GetString(key);
        return string.IsNullOrEmpty(s) ? null : s;
    }

    public string? GetNonBlankString(string key)
    {
        var s = GetString(key);
        return string.IsNullOrWhiteSpace(s) ? null : s;
    }

    public bool? GetBool(string key) => this[key]?.AsBool;

    public int? GetInt(string key) => this[key] is DshJsonNumber n ? n.AsInt : null;

    public long? GetLong(string key) => this[key] is DshJsonNumber n ? n.AsLong : null;

    public double? GetDouble(string key) => this[key] is DshJsonNumber n ? n.AsDouble : null;

    public string? GetScalar(string key) => this[key] switch
    {
        DshJsonNumber n => n.Raw,
        DshJsonString s => s.Value,
        _ => null
    };

    public DshJsonObject? GetObject(string key) => this[key]?.AsObject;

    public IReadOnlyList<DshJsonValue>? GetArray(string key) => this[key]?.AsArray;

    public IReadOnlyList<string> GetStringList(string key)
    {
        var arr = GetArray(key);
        if (arr is null) return [];
        var list = new List<string>(arr.Count);
        foreach (var item in arr)
        {
            if (item is DshJsonString s) list.Add(s.Value);
        }
        return list;
    }

    public bool Equals(DshJsonObject? other)
    {
        if (other is null) return false;
        if (ReferenceEquals(this, other)) return true;
        if (Count != other.Count) return false;
        foreach (var (k, v) in _entries)
        {
            if (!other.TryGetValue(k, out var ov) || !Equals(v, ov)) return false;
        }
        return true;
    }

    public override int GetHashCode()
    {
        var hash = Count;
        foreach (var (k, v) in _entries)
        {
            hash ^= HashCode.Combine(k, v);
        }
        return hash;
    }
}

/// <summary>
/// JSON 字符串字面量转义工具（与 Kotlin JsonString.of、Swift JsonString.of 对齐）。
/// </summary>
public static class JsonString
{
    public static string Of(string value)
    {
        var sb = new StringBuilder(value.Length + 2);
        sb.Append('"');
        foreach (var ch in value)
        {
            switch (ch)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case < (char)0x20:
                    sb.Append($"\\u{(int)ch:x4}");
                    break;
                default:
                    sb.Append(ch);
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }
}

/// <summary>
/// 严格 RFC 8259 JSON 解析与编码器。
/// </summary>
public static class DshJson
{
    public const int MaxDepth = 512;

    public static DshJsonValue? Parse(string text)
    {
        if (string.IsNullOrEmpty(text)) return null;
        var parser = new Parser(text);
        var value = parser.ParseValue(0);
        if (value is null) return null;
        parser.SkipWhitespace();
        return parser.AtEnd ? value : null;
    }

    public static string Encode(DshJsonValue value)
    {
        var sb = new StringBuilder();
        Write(value, sb);
        return sb.ToString();
    }

    private static void Write(DshJsonValue value, StringBuilder sb)
    {
        switch (value)
        {
            case DshJsonNull:
                sb.Append("null");
                break;
            case DshJsonBool b:
                sb.Append(b.Value ? "true" : "false");
                break;
            case DshJsonNumber n:
                sb.Append(n.Raw);
                break;
            case DshJsonString s:
                sb.Append(JsonString.Of(s.Value));
                break;
            case DshJsonArray arr:
                sb.Append('[');
                for (var i = 0; i < arr.Items.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    Write(arr.Items[i], sb);
                }
                sb.Append(']');
                break;
            case DshJsonObject obj:
                sb.Append('{');
                for (var i = 0; i < obj.Entries.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    sb.Append(JsonString.Of(obj.Entries[i].Key));
                    sb.Append(':');
                    Write(obj.Entries[i].Value, sb);
                }
                sb.Append('}');
                break;
        }
    }

    private ref struct Parser(string src)
    {
        private readonly string _src = src;
        private int _pos = 0;

        public readonly bool AtEnd => _pos >= _src.Length;

        public void SkipWhitespace()
        {
            while (_pos < _src.Length)
            {
                var c = _src[_pos];
                if (c is ' ' or '\t' or '\r' or '\n')
                {
                    _pos++;
                }
                else
                {
                    break;
                }
            }
        }

        public DshJsonValue? ParseValue(int depth)
        {
            if (depth > MaxDepth) return null;
            SkipWhitespace();
            if (_pos >= _src.Length) return null;

            return _src[_pos] switch
            {
                '{' => ParseObject(depth + 1),
                '[' => ParseArray(depth + 1),
                '"' => ParseStringValue(),
                't' => ParseLiteral("true", new DshJsonBool(true)),
                'f' => ParseLiteral("false", new DshJsonBool(false)),
                'n' => ParseLiteral("null", DshJsonNull.Instance),
                '-' or (>= '0' and <= '9') => ParseNumber(),
                _ => null
            };
        }

        private DshJsonValue? ParseLiteral(string literal, DshJsonValue result)
        {
            if (_pos + literal.Length > _src.Length) return null;
            if (!string.Equals(_src.Substring(_pos, literal.Length), literal, StringComparison.Ordinal))
            {
                return null;
            }
            _pos += literal.Length;
            return result;
        }

        private DshJsonObject? ParseObject(int depth)
        {
            if (depth > MaxDepth) return null;
            _pos++; // '{'
            SkipWhitespace();
            var entries = new List<KeyValuePair<string, DshJsonValue>>();
            if (_pos < _src.Length && _src[_pos] == '}')
            {
                _pos++;
                return new DshJsonObject(entries);
            }

            while (true)
            {
                SkipWhitespace();
                if (_pos >= _src.Length || _src[_pos] != '"') return null;
                var key = ParseRawString();
                if (key is null) return null;
                SkipWhitespace();
                if (_pos >= _src.Length || _src[_pos] != ':') return null;
                _pos++;
                var val = ParseValue(depth);
                if (val is null) return null;
                entries.Add(new KeyValuePair<string, DshJsonValue>(key, val));
                SkipWhitespace();
                if (_pos >= _src.Length) return null;
                if (_src[_pos] == '}')
                {
                    _pos++;
                    return new DshJsonObject(entries);
                }
                if (_src[_pos] != ',') return null;
                _pos++;
            }
        }

        private DshJsonArray? ParseArray(int depth)
        {
            if (depth > MaxDepth) return null;
            _pos++; // '['
            SkipWhitespace();
            var items = new List<DshJsonValue>();
            if (_pos < _src.Length && _src[_pos] == ']')
            {
                _pos++;
                return new DshJsonArray(items);
            }

            while (true)
            {
                var val = ParseValue(depth);
                if (val is null) return null;
                items.Add(val);
                SkipWhitespace();
                if (_pos >= _src.Length) return null;
                if (_src[_pos] == ']')
                {
                    _pos++;
                    return new DshJsonArray(items);
                }
                if (_src[_pos] != ',') return null;
                _pos++;
            }
        }

        private DshJsonString? ParseStringValue()
        {
            var s = ParseRawString();
            return s is null ? null : new DshJsonString(s);
        }

        private string? ParseRawString()
        {
            if (_pos >= _src.Length || _src[_pos] != '"') return null;
            _pos++;
            var sb = new StringBuilder();
            while (_pos < _src.Length)
            {
                var c = _src[_pos++];
                if (c == '"') return sb.ToString();
                if (c < 0x20) return null; // RFC 8259 forbids unescaped control characters
                if (c == '\\')
                {
                    if (_pos >= _src.Length) return null;
                    var esc = _src[_pos++];
                    switch (esc)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (!TryReadHex4(out var codeUnit)) return null;
                            if (char.IsHighSurrogate((char)codeUnit))
                            {
                                if (_pos + 6 <= _src.Length && _src[_pos] == '\\' && _src[_pos + 1] == 'u')
                                {
                                    _pos += 2;
                                    if (!TryReadHex4(out var lowUnit) || !char.IsLowSurrogate((char)lowUnit))
                                    {
                                        return null;
                                    }
                                    sb.Append((char)codeUnit);
                                    sb.Append((char)lowUnit);
                                }
                                else
                                {
                                    return null;
                                }
                            }
                            else if (char.IsLowSurrogate((char)codeUnit))
                            {
                                return null;
                            }
                            else
                            {
                                sb.Append((char)codeUnit);
                            }
                            break;
                        default:
                            return null;
                    }
                }
                else
                {
                    sb.Append(c);
                }
            }
            return null;
        }

        private bool TryReadHex4(out int value)
        {
            value = 0;
            if (_pos + 4 > _src.Length) return false;
            for (var i = 0; i < 4; i++)
            {
                var ch = _src[_pos++];
                var d = ch switch
                {
                    >= '0' and <= '9' => ch - '0',
                    >= 'a' and <= 'f' => ch - 'a' + 10,
                    >= 'A' and <= 'F' => ch - 'A' + 10,
                    _ => -1
                };
                if (d < 0) return false;
                value = (value << 4) | d;
            }
            return true;
        }

        private DshJsonNumber? ParseNumber()
        {
            var start = _pos;
            if (_pos < _src.Length && _src[_pos] == '-') _pos++;
            if (_pos >= _src.Length) return null;

            if (_src[_pos] == '0')
            {
                _pos++;
                // Reject leading zero followed immediately by another digit (e.g. 01)
                if (_pos < _src.Length && _src[_pos] is >= '0' and <= '9') return null;
            }
            else if (_src[_pos] is >= '1' and <= '9')
            {
                while (_pos < _src.Length && _src[_pos] is >= '0' and <= '9') _pos++;
            }
            else
            {
                return null;
            }

            if (_pos < _src.Length && _src[_pos] == '.')
            {
                _pos++;
                var fracStart = _pos;
                while (_pos < _src.Length && _src[_pos] is >= '0' and <= '9') _pos++;
                if (_pos == fracStart) return null;
            }

            if (_pos < _src.Length && _src[_pos] is 'e' or 'E')
            {
                _pos++;
                if (_pos < _src.Length && _src[_pos] is '+' or '-') _pos++;
                var expStart = _pos;
                while (_pos < _src.Length && _src[_pos] is >= '0' and <= '9') _pos++;
                if (_pos == expStart) return null;
            }

            return new DshJsonNumber(_src[start.._pos]);
        }
    }
}
