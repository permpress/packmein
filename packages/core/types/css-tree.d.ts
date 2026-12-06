// css-tree ships no types, and @types/css-tree does not declare the `css-tree/tokenizer` entry that
// core imports. Only what core uses is declared.
declare module 'css-tree/tokenizer' {
  export function tokenize(
    source: string,
    onToken: (type: number, start: number, end: number) => void,
  ): void
  export const tokenTypes: {
    readonly Ident: number
    readonly Function: number
    readonly AtKeyword: number
    readonly String: number
    readonly BadString: number
    readonly Url: number
    readonly BadUrl: number
    readonly Delim: number
    readonly WhiteSpace: number
    readonly CDO: number
    readonly Colon: number
    readonly Semicolon: number
    readonly Comma: number
    readonly LeftSquareBracket: number
    readonly RightSquareBracket: number
    readonly LeftParenthesis: number
    readonly RightParenthesis: number
    readonly LeftCurlyBracket: number
    readonly RightCurlyBracket: number
    readonly Comment: number
  }
}
