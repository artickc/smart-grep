/**
 * Smart Grep Tool v5.0 - Bulletproof AI-Friendly Search
 * 
 * Ultra-fast content search with rich context and AI-friendly output.
 * Designed to work intuitively on first attempt by any AI agent.
 * 
 * Improvements:
 * - Large file handling (files over 10MB searched in chunks)
 * - Better error reporting
 * - Auto-detection of literal patterns (hyphens, CSS selectors)
 * - Description parameter as alias for pattern
 */
import { tool } from "@opencode-ai/plugin"
import * as path from "path"
import * as fs from "fs"

const DESCRIPTION = `Search file contents - fast, cross-platform grep replacement.

REQUIRED: pattern - The text or regex to search for.

USAGE:
  { pattern: "TODO" }                     - Find all TODOs
  { pattern: "async function" }           - Find async functions
  { pattern: "import.*React" }            - Find React imports (regex)
  { pattern: "useState(", fixedStrings: true } - Literal search (escape regex)

OPTIONS:
  path: "src/"           - Directory to search (default: cwd)
  include: "*.ts"        - Only search these files
  exclude: "*.test.ts"   - Skip these files
  contextLines: 2        - Show lines before/after match
  maxResults: 100        - Limit results (default: 100)
  caseSensitive: true    - Case-sensitive search
  wordBoundary: true     - Match whole words only
  fixedStrings: true     - Treat pattern as literal, not regex
  countOnly: true        - Just count matches`

interface GrepMatch {
  file: string
  line: number
  column: number
  text: string
  beforeContext: string[]
  afterContext: string[]
}

interface GrepResult {
  matches: GrepMatch[]
  fileCount: number
  matchCount: number
  truncated: boolean
}

function globToRegex(pattern: string): RegExp {
  let regexStr = pattern
    .replace(/\./g, '\\.')
    .replace(/\?/g, '.')
    .replace(/\*\*/g, '<<<GLOBSTAR>>>')
    .replace(/\*/g, '[^/\\\\]*')
    .replace(/<<<GLOBSTAR>>>/g, '.*')
  
  regexStr = regexStr.replace(/\{([^}]+)\}/g, (_, alts) => {
    return '(' + alts.split(',').map((a: string) => a.trim()).join('|') + ')'
  })
  
  return new RegExp('^' + regexStr + '$', 'i')
}

function collectFiles(
  dir: string,
  includePattern: RegExp | null,
  excludePatterns: RegExp[],
  maxFiles: number,
  results: string[],
  baseDir: string
): void {
  if (results.length >= maxFiles) return
  
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  
  for (const entry of entries) {
    if (results.length >= maxFiles) return
    
    const fullPath = path.join(dir, entry.name)
    const relativePath = path.relative(baseDir, fullPath).replace(/\\/g, '/')
    
    if (entry.name.startsWith('.')) continue
    
    let excluded = false
    for (const ex of excludePatterns) {
      if (ex.test(entry.name) || ex.test(relativePath)) {
        excluded = true
        break
      }
    }
    if (excluded) continue
    
    if (entry.isDirectory()) {
      collectFiles(fullPath, includePattern, excludePatterns, maxFiles, results, baseDir)
    } else if (entry.isFile()) {
      if (!includePattern || includePattern.test(relativePath) || includePattern.test(entry.name)) {
        results.push(fullPath)
      }
    }
  }
}

/**
 * Search large files by reading in chunks to avoid memory issues
 */
function searchLargeFile(
  filePath: string,
  searchRegex: RegExp,
  contextLines: number,
  invertMatch: boolean,
  baseDir: string
): GrepMatch[] {
  const matches: GrepMatch[] = []
  const relativePath = path.relative(baseDir, filePath).replace(/\\/g, '/')
  
  try {
    const chunkSize = 1024 * 1024
    const fd = fs.openSync(filePath, 'r')
    const fileSize = fs.fstatSync(fd).size
    
    let buffer = Buffer.alloc(chunkSize)
    let position = 0
    let lineNumber = 1
    let leftover = ''
    
    while (position < fileSize && matches.length < 100) {
      const bytesRead = fs.readSync(fd, buffer, 0, chunkSize, position)
      const chunk = leftover + buffer.slice(0, bytesRead).toString('utf8')
      
      if (chunk.includes('\0')) {
        fs.closeSync(fd)
        return matches
      }
      
      const lines = chunk.split('\n')
      leftover = lines.pop() || ''
      
      for (const line of lines) {
        const isMatch = searchRegex.test(line)
        
        if ((isMatch && !invertMatch) || (!isMatch && invertMatch)) {
          matches.push({
            file: relativePath,
            line: lineNumber,
            column: 0,
            text: line.length > 200 ? line.substring(0, 197) + '...' : line,
            beforeContext: [],
            afterContext: []
          })
          
          if (matches.length >= 100) break
        }
        lineNumber++
      }
      
      position += bytesRead
    }
    
    if (leftover && matches.length < 100) {
      const isMatch = searchRegex.test(leftover)
      if ((isMatch && !invertMatch) || (!isMatch && invertMatch)) {
        matches.push({
          file: relativePath,
          line: lineNumber,
          column: 0,
          text: leftover.length > 200 ? leftover.substring(0, 197) + '...' : leftover,
          beforeContext: [],
          afterContext: []
        })
      }
    }
    
    fs.closeSync(fd)
  } catch {
    // Ignore errors for large file search
  }
  
  return matches
}

function searchFile(
  filePath: string,
  searchRegex: RegExp,
  contextLines: number,
  invertMatch: boolean,
  baseDir: string,
  maxFileSize: number = 10 * 1024 * 1024
): GrepMatch[] {
  const matches: GrepMatch[] = []
  
  let fileStats: fs.Stats
  try {
    fileStats = fs.statSync(filePath)
  } catch {
    return matches
  }
  
  if (fileStats.size > maxFileSize) {
    return searchLargeFile(filePath, searchRegex, contextLines, invertMatch, baseDir)
  }
  
  let content: string
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    return matches
  }
  
  if (content.includes('\0')) {
    return matches
  }
  
  const lines = content.split('\n')
  const relativePath = path.relative(baseDir, filePath).replace(/\\/g, '/')
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const isMatch = searchRegex.test(line)
    
    if ((isMatch && !invertMatch) || (!isMatch && invertMatch)) {
      const beforeStart = Math.max(0, i - contextLines)
      const afterEnd = Math.min(lines.length - 1, i + contextLines)
      
      const beforeContext = contextLines > 0 ? lines.slice(beforeStart, i) : []
      const afterContext = contextLines > 0 ? lines.slice(i + 1, afterEnd + 1) : []
      
      let column = 0
      if (!invertMatch) {
        const match = line.match(searchRegex)
        if (match && match.index !== undefined) {
          column = match.index
        }
      }
      
      matches.push({
        file: relativePath,
        line: i + 1,
        column,
        text: line,
        beforeContext,
        afterContext
      })
    }
  }
  
  return matches
}

function formatOutput(result: GrepResult, pattern: string, showContext: boolean): string {
  const lines: string[] = []
  
  lines.push(`🔍 GREP: "${pattern}"`)
  lines.push(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`)
  lines.push(`📊 ${result.matchCount} matches in ${result.fileCount} files${result.truncated ? ' (TRUNCATED)' : ''}`)
  lines.push(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`)
  lines.push(``)
  
  if (result.matchCount === 0) {
    lines.push(`No matches found.`)
    lines.push(``)
    lines.push(`💡 Tips:`)
    lines.push(`   • Check pattern spelling`)
    lines.push(`   • Use fixedStrings: true for literal search`)
    lines.push(`   • Broaden the include filter`)
    return lines.join('\n')
  }
  
  const byFile = new Map<string, GrepMatch[]>()
  for (const match of result.matches) {
    const existing = byFile.get(match.file) || []
    existing.push(match)
    byFile.set(match.file, existing)
  }
  
  for (const [file, matches] of byFile) {
    const fileName = path.basename(file)
    const dirName = path.dirname(file)
    
    lines.push(`📁 ${fileName}`)
    lines.push(`   ${dirName}`)
    lines.push(`┌─────────────────────────────────────────────────`)
    
    for (const match of matches) {
      if (showContext && match.beforeContext.length > 0) {
        for (const ctx of match.beforeContext.slice(-2)) {
          lines.push(`│     │ ${ctx.substring(0, 100)}`)
        }
      }
      
      const lineNum = String(match.line).padStart(4, ' ')
      const preview = match.text.length > 100 
        ? match.text.substring(0, 97) + '...' 
        : match.text
      lines.push(`│${lineNum}│ ${preview}`)
      
      if (showContext && match.afterContext.length > 0) {
        for (const ctx of match.afterContext.slice(0, 2)) {
          lines.push(`│     │ ${ctx.substring(0, 100)}`)
        }
        lines.push(`│     │`)
      }
    }
    
    lines.push(`└─────────────────────────────────────────────────`)
    lines.push(``)
  }
  
  return lines.join('\n')
}

export default tool({
  description: DESCRIPTION,
  args: {
    pattern: tool.schema.string().optional().describe(
      "The text or regex pattern to search for. Examples: 'TODO', 'async function', 'import.*from'"
    ),
    
    query: tool.schema.string().optional().describe(
      "Natural language query that may contain a search pattern. E.g., 'find all TODO comments'"
    ),
    
    description: tool.schema.string().optional().describe(
      "Alias for pattern. Can contain pattern directly or in 'pattern: X' format."
    ),
    
    path: tool.schema.string().optional().describe(
      "Directory to search in. Defaults to current working directory."
    ),
    include: tool.schema.string().optional().describe(
      "File pattern to include (e.g., '*.ts', '*.{js,jsx}')."
    ),
    exclude: tool.schema.string().optional().describe(
      "File pattern to exclude (e.g., 'node_modules', '*.test.ts')."
    ),
    maxResults: tool.schema.number().optional().describe(
      "Maximum number of results to return. Default: 100."
    ),
    contextLines: tool.schema.number().optional().describe(
      "Number of context lines before and after match. Default: 0."
    ),
    caseSensitive: tool.schema.boolean().optional().describe(
      "Whether search is case-sensitive. Default: false (smart case)."
    ),
    wordBoundary: tool.schema.boolean().optional().describe(
      "Only match whole words (word boundaries). Default: false."
    ),
    fixedStrings: tool.schema.boolean().optional().describe(
      "Treat pattern as literal string, not regex. Default: false."
    ),
    lineRegex: tool.schema.boolean().optional().describe(
      "Only match if entire line matches the pattern. Default: false."
    ),
    invertMatch: tool.schema.boolean().optional().describe(
      "Invert matching - show lines that DON'T match. Default: false."
    ),
    countOnly: tool.schema.boolean().optional().describe(
      "Only return count of matches, not content. Default: false."
    ),
  },
  
  async execute(args, ctx) {
    // INTUITIVE PATTERN EXTRACTION
    // 1. { pattern: "TODO" } - correct way
    // 2. { query: "pattern: TODO" } - natural language in query field
    // 3. { query: "TODO" } - just the pattern in query field
    // 4. { description: "TODO" } - using description alias
    
    let pattern = args.pattern
    
    // Try description first (explicit alias)
    if (!pattern || typeof pattern !== 'string' || pattern.trim() === '') {
      const description = (args as any).description
      if (description && typeof description === 'string' && description.trim()) {
        const patternMatch = description.match(/pattern[:\s=]+["']?([^\s"']+)["']?/i)
        if (patternMatch) {
          pattern = patternMatch[1]
        } else {
          pattern = description.trim()
        }
      }
    }
    
    // Try query field
    if (!pattern || typeof pattern !== 'string' || pattern.trim() === '') {
      const query = args.query
      
      if (query && typeof query === 'string') {
        const patternMatch = query.match(/pattern[:\s=]+["']?([^\s"',]+)["']?/i)
        if (patternMatch) {
          pattern = patternMatch[1]
        }
        else if (query.match(/(?:search|find|grep|look)\s+(?:for\s+)?["']?([^\s"',]+)["']?/i)) {
          const match = query.match(/(?:search|find|grep|look)\s+(?:for\s+)?["']?([^\s"',]+)["']?/i)
          if (match) pattern = match[1]
        }
        else if (query.trim()) {
          pattern = query.replace(/^(pattern|search|find|grep)[:\s=]+/i, '').trim()
        }
      }
    }
    
    if (!pattern || typeof pattern !== 'string' || pattern.trim() === '') {
      throw new Error(`❌ MISSING REQUIRED PARAMETER: 'pattern'

You must provide a search pattern.

USAGE:
  smart_grep({ pattern: "TODO" })
  smart_grep({ pattern: "async function", include: "*.ts" })
  smart_grep({ pattern: "useState(", fixedStrings: true })`)
    }
    
    pattern = pattern.trim().replace(/^["']|["']$/g, '')
    
    const searchPath = args.path || process.cwd()
    const maxResults = args.maxResults || 100
    const contextLines = args.contextLines || 0
    const invertMatch = args.invertMatch || false
    
    if (!fs.existsSync(searchPath)) {
      throw new Error(`❌ PATH NOT FOUND: ${searchPath}`)
    }
    
    // Build search regex
    let searchPattern = pattern
    
    // AUTO-DETECT: If pattern looks like a literal string (contains hyphens,
    // looks like a CSS class/ID, or has no regex metacharacters), treat as literal
    const looksLikeLiteral = /^[\w\-\.#@]+$/.test(pattern) || pattern.includes('-')
    const useFixedStrings = args.fixedStrings || (looksLikeLiteral && !pattern.includes('*') && !pattern.includes('+') && !pattern.includes('?'))
    
    if (useFixedStrings) {
      // Escape all regex special characters including hyphens
      searchPattern = searchPattern.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')
    }
    
    if (args.wordBoundary) {
      searchPattern = `\\b${searchPattern}\\b`
    }
    
    if (args.lineRegex) {
      searchPattern = `^${searchPattern}$`
    }
    
    let flags = 'g'
    if (!args.caseSensitive && pattern === pattern.toLowerCase()) {
      flags += 'i'
    }
    
    let searchRegex: RegExp
    try {
      searchRegex = new RegExp(searchPattern, flags)
    } catch (e: any) {
      throw new Error(`❌ INVALID REGEX: "${pattern}"\n\n${e.message}\n\n💡 Use fixedStrings: true for literal search`)
    }
    
    const excludePatterns: RegExp[] = [/^\.git$/, /^node_modules$/, /^\.DS_Store$/]
    if (args.exclude) {
      excludePatterns.push(globToRegex(args.exclude))
    }
    
    const includePattern = args.include ? globToRegex(args.include) : null
    
    const files: string[] = []
    collectFiles(searchPath, includePattern, excludePatterns, 5000, files, searchPath)
    
    const allMatches: GrepMatch[] = []
    let truncated = false
    
    for (const file of files) {
      if (allMatches.length >= maxResults) {
        truncated = true
        break
      }
      
      const matches = searchFile(file, searchRegex, contextLines, invertMatch, searchPath)
      
      for (const match of matches) {
        if (allMatches.length >= maxResults) {
          truncated = true
          break
        }
        allMatches.push(match)
      }
    }
    
    if (args.countOnly) {
      const fileSet = new Set(allMatches.map(m => m.file))
      return `🔍 COUNT: "${pattern}"\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n📊 ${allMatches.length} matches in ${fileSet.size} files`
    }
    
    const fileSet = new Set(allMatches.map(m => m.file))
    const result: GrepResult = {
      matches: allMatches,
      fileCount: fileSet.size,
      matchCount: allMatches.length,
      truncated
    }
    
    return formatOutput(result, pattern, contextLines > 0)
  }
})
