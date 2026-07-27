/**
 * Obsidian-flavoured search query language, kept deliberately small:
 *
 *   term              substring match on file name, path or tag
 *   "two words"       quoted phrase
 *   path:folder/      substring match on the vault-relative path
 *   file:name         substring match on the file name
 *   tag:project       tag match (prefix-aware: `tag:work` matches `work/urgent`)
 *   -term             negation
 *   a OR b            alternation (implicit AND otherwise)
 */

export interface QueryTarget {
  path: string;
  name: string;
  tags: readonly string[];
}

export type Predicate = (target: QueryTarget) => boolean;

type Field = "any" | "path" | "file" | "tag";

interface Term {
  field: Field;
  value: string;
  negated: boolean;
}

export const MATCH_ALL: Predicate = () => true;

export function compileQuery(query: string): Predicate {
  const groups = groupTerms(tokenize(query));
  if (groups.length === 0) return MATCH_ALL;

  return (target) => {
    for (const group of groups) {
      let all = true;
      for (const term of group) {
        if (matchTerm(term, target) === term.negated) {
          all = false;
          break;
        }
      }
      if (all) return true;
    }
    return false;
  };
}

function matchTerm(term: Term, target: QueryTarget): boolean {
  const { field, value } = term;
  if (field === "path") return target.path.toLowerCase().includes(value);
  if (field === "file") return target.name.toLowerCase().includes(value);
  if (field === "tag") return matchTag(target.tags, value);
  return (
    target.name.toLowerCase().includes(value) ||
    target.path.toLowerCase().includes(value) ||
    matchTag(target.tags, value)
  );
}

function matchTag(tags: readonly string[], value: string): boolean {
  for (const tag of tags) {
    const lower = tag.toLowerCase();
    if (lower === value || lower.startsWith(`${value}/`) || lower.includes(value)) return true;
  }
  return false;
}

function tokenize(query: string): (Term | "OR")[] {
  const out: (Term | "OR")[] = [];
  let i = 0;

  while (i < query.length) {
    while (i < query.length && /\s/.test(query[i])) i++;
    if (i >= query.length) break;

    let negated = false;
    if (query[i] === "-" || query[i] === "!") {
      negated = true;
      i++;
    }

    let field: Field = "any";
    const fieldMatch = /^(path|file|tag|tags):/i.exec(query.slice(i));
    if (fieldMatch) {
      const raw = fieldMatch[1].toLowerCase();
      field = raw === "tags" ? "tag" : (raw as Field);
      i += fieldMatch[0].length;
    }

    let value: string;
    if (query[i] === '"') {
      const end = query.indexOf('"', i + 1);
      value = end === -1 ? query.slice(i + 1) : query.slice(i + 1, end);
      i = end === -1 ? query.length : end + 1;
    } else {
      let end = i;
      while (end < query.length && !/\s/.test(query[end])) end++;
      value = query.slice(i, end);
      i = end;
    }

    if (value === "OR" && field === "any" && !negated) {
      out.push("OR");
      continue;
    }
    if (value === "AND" && field === "any" && !negated) continue;
    if (!value) continue;

    out.push({ field, value: value.toLowerCase().replace(/^#/, ""), negated });
  }
  return out;
}

function groupTerms(tokens: (Term | "OR")[]): Term[][] {
  const groups: Term[][] = [];
  let current: Term[] = [];
  for (const token of tokens) {
    if (token === "OR") {
      if (current.length) groups.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length) groups.push(current);
  return groups;
}
