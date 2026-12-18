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

local function install(update)
  local success = ts.install(ensure):wait(600000)
  if update and success then
    success = ts.update():wait(600000)
  end
  local installed = ts.get_installed 'parsers'
  local absent = vim.tbl_filter(function(lang)
    if not vim.list_contains(installed, lang) then
      return true
    end
    local ok, loaded = pcall(vim.treesitter.language.add, lang)
    return not (ok and loaded)
  end, ensure)
  assert(#absent == 0, 'Missing Treesitter parsers: ' .. table.concat(absent, ', '))
  assert(success, 'Treesitter parser maintenance failed')
end

return { install = install }
