local ensure = {
  'python',
  'sql',
  'json',
  'csv',
  'bash',
  'html',
  'css',
  'javascript',
  'typescript',
  'tsx',
  'diff',
  'lua',
  'luadoc',
  'markdown',
  'markdown_inline',
  'gitignore',
  'rust',
  'dockerfile',
  'yaml',
  'hcl',
  'terraform',
  'jinja',
  'toml',
  'ini',
  'xml',
  'regex',
  'vim',
  'vimdoc',
  'go',
  'gomod',
  'gosum',
  'gowork',
  'gotmpl',
  'helm',
  'jsonnet',
  'nix',
  'gitcommit',
  'git_rebase',
}

local ts = require 'nvim-treesitter'

local function missing()
  local installed = ts.get_installed 'parsers'
  return vim.tbl_filter(function(lang)
    if not vim.list_contains(installed, lang) then
      return true
    end
    local ok, loaded = pcall(vim.treesitter.language.add, lang)
    return not (ok and loaded)
  end, ensure)
end

local function install(update)
  local absent = missing()
  local success = #absent == 0 or ts.install(absent, { force = true }):wait(600000)
  if update and success then
    success = ts.update():wait(600000)
  end
  absent = missing()
  assert(#absent == 0, 'Missing Treesitter parsers: ' .. table.concat(absent, ', '))
  assert(success, 'Treesitter parser maintenance failed')
end

return { install = install }
