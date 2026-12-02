using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 轻量 Markdown 块级/行内解析（与 MarkdownParse.kt / MarkdownParse.swift 对齐，无全局可变状态）。
/// </summary>
public static partial class MarkdownParse
{
    public enum InlineKind
    {
        Plain,
        Bold,
        Italic,
        Code,
        Link
    }

    public sealed record InlinePart(InlineKind Kind, string Text, string? Url = null);

    public abstract record MdBlock
    {
        public sealed record Heading(int Level, IReadOnlyList<InlinePart> Parts) : MdBlock;
        public sealed record Bullet(IReadOnlyList<InlinePart> Parts) : MdBlock;
        public sealed record Ordered(string Index, IReadOnlyList<InlinePart> Parts) : MdBlock;
        public sealed record Code(string Text) : MdBlock;
        public sealed record Table(IReadOnlyList<IReadOnlyList<InlinePart>> Header, IReadOnlyList<IReadOnlyList<IReadOnlyList<InlinePart>>> Rows) : MdBlock;
        public sealed record Paragraph(IReadOnlyList<InlinePart> Parts) : MdBlock;
        public sealed record Task(bool Checked, IReadOnlyList<InlinePart> Parts) : MdBlock;
        public sealed record Image(string Alt, string Src) : MdBlock;
    }

    [GeneratedRegex(@"^\d+\. ")]
    private static partial Regex OrderedPrefixRegex();

    [GeneratedRegex(@"^[-*] \[([ xX])\] (.*)$")]
    private static partial Regex TaskRegex();

    [GeneratedRegex(@"^!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)$")]
    private static partial Regex ImageLineRegex();

    [GeneratedRegex(@"\*\*(.+?)\*\*")]
    private static partial Regex BoldRegex();

    [GeneratedRegex(@"(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)")]
    private static partial Regex ItalicRegex();

    [GeneratedRegex(@"`([^`]+)`")]
    private static partial Regex CodeRegex();

    [GeneratedRegex(@"\[([^\]]+)\]\(([^)]+)\)")]
    private static partial Regex LinkRegex();

    [GeneratedRegex(@"[\t\r\n]+")]
    private static partial Regex TsvControlRegex();

    public static IReadOnlyList<MdBlock> ParseBlocks(string markdown)
    {
        var output = new List<MdBlock>();
        var lines = SplitLines(markdown);
        var i = 0;
        while (i < lines.Count)
        {
            var line = lines[i];
            if (line.StartsWith("```", StringComparison.Ordinal))
            {
                var codeLines = new List<string>();
                i++;
                while (i < lines.Count && !lines[i].StartsWith("```", StringComparison.Ordinal))
                {
                    codeLines.Add(lines[i]);
                    i++;
                }
                i++;
                output.Add(new MdBlock.Code(string.Join("\n", codeLines)));
                continue;
            }
            if (line.StartsWith("### ", StringComparison.Ordinal))
            {
                output.Add(new MdBlock.Heading(3, ParseInline(line[4..])));
            }
            else if (line.StartsWith("## ", StringComparison.Ordinal))
            {
                output.Add(new MdBlock.Heading(2, ParseInline(line[3..])));
            }
            else if (line.StartsWith("# ", StringComparison.Ordinal))
            {
                output.Add(new MdBlock.Heading(1, ParseInline(line[2..])));
            }
            else if (MatchTask(line) is { } task)
            {
                output.Add(new MdBlock.Task(task.Checked, ParseInline(task.Body)));
            }
            else if (MatchImage(line.Trim()) is { } img)
            {
                output.Add(new MdBlock.Image(img.Alt, img.Src));
            }
            else if (line.StartsWith("- ", StringComparison.Ordinal))
            {
                output.Add(new MdBlock.Bullet(ParseInline(line[2..])));
            }
            else if (MatchOrdered(line) is { } ordered)
            {
                output.Add(new MdBlock.Ordered(ordered.Index, ParseInline(ordered.Body)));
            }
            else if (line.StartsWith('|') && i + 1 < lines.Count && lines[i + 1].StartsWith('|'))
            {
                var header = SplitTableRow(line).Select(ParseInline).ToList();
                i += 2;
                var rows = new List<IReadOnlyList<IReadOnlyList<InlinePart>>>();
                while (i < lines.Count && lines[i].StartsWith('|'))
                {
                    rows.Add(SplitTableRow(lines[i]).Select(ParseInline).ToList());
                    i++;
                }
                output.Add(new MdBlock.Table(header, rows));
                continue;
            }
            else if (line.Trim().Length > 0)
            {
                output.Add(new MdBlock.Paragraph(ParseInline(line)));
            }
            i++;
        }
        return output;
    }

    public static IReadOnlyList<InlinePart> ParseInline(string text)
    {
        var parts = new List<InlinePart>();
        var rest = text;
        while (rest.Length > 0)
        {
            var candidates = new List<(int Start, int Length, InlinePart Part)>();
            AddCandidate(BoldRegex().Match(rest), m => new InlinePart(InlineKind.Bold, m.Groups[1].Value));
            AddCandidate(CodeRegex().Match(rest), m => new InlinePart(InlineKind.Code, m.Groups[1].Value));
            AddCandidate(LinkRegex().Match(rest), m => new InlinePart(InlineKind.Link, m.Groups[1].Value, m.Groups[2].Value));
            AddCandidate(ItalicRegex().Match(rest), m => new InlinePart(InlineKind.Italic, m.Groups[1].Value));

            void AddCandidate(Match m, Func<Match, InlinePart> make)
            {
                if (m.Success) candidates.Add((m.Index, m.Length, make(m)));
            }

            if (candidates.Count == 0)
            {
                parts.Add(new InlinePart(InlineKind.Plain, rest));
                break;
            }
            var hit = candidates.MinBy(c => c.Start);
            if (hit.Start > 0)
            {
                parts.Add(new InlinePart(InlineKind.Plain, rest[..hit.Start]));
            }
            parts.Add(hit.Part);
            rest = rest[(hit.Start + hit.Length)..];
        }
        return parts;
    }

    public static string Plain(IReadOnlyList<InlinePart> parts) =>
        string.Concat(parts.Select(p => p.Text));

    public static string Tsv(IReadOnlyList<IReadOnlyList<InlinePart>> header, IReadOnlyList<IReadOnlyList<IReadOnlyList<InlinePart>>> rows)
    {
        static string Cell(IReadOnlyList<InlinePart> parts)
        {
            var text = Plain(parts);
            return TsvControlRegex().Replace(text, " ").Trim();
        }
        var width = header.Count;
        var lines = new List<string> { string.Join("\t", header.Select(Cell)) };
        foreach (var row in rows)
        {
            var count = Math.Max(width, row.Count);
            var cells = Enumerable.Range(0, count).Select(idx => idx < row.Count ? Cell(row[idx]) : "");
            lines.Add(string.Join("\t", cells));
        }
        return string.Join("\n", lines);
    }

    private static IReadOnlyList<string> SplitLines(string text)
    {
        var normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
        return normalized.Split('\n');
    }

    private static (bool Checked, string Body)? MatchTask(string line)
    {
        var m = TaskRegex().Match(line);
        if (!m.Success) return null;
        return (m.Groups[1].Value.Trim().Length > 0, m.Groups[2].Value);
    }

    private static (string Alt, string Src)? MatchImage(string line)
    {
        var m = ImageLineRegex().Match(line);
        if (!m.Success) return null;
        var src = m.Groups[2].Value;
        if (src.StartsWith('<') && src.EndsWith('>') && src.Length >= 2)
        {
            src = src[1..^1];
        }
        return (m.Groups[1].Value, src.Trim());
    }

    private static (string Index, string Body)? MatchOrdered(string line)
    {
        var m = OrderedPrefixRegex().Match(line);
        if (!m.Success) return null;
        return (m.Value[..^2], line[m.Length..]);
    }

    private static IReadOnlyList<string> SplitTableRow(string line)
    {
        var trimmed = line.TrimStart('|').TrimEnd('|');
        return trimmed.Split('|').Select(c => c.Trim()).ToList();
    }
}
