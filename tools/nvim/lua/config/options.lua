vim.g.mapleader = ' '
vim.g.maplocalleader = ' '
vim.g.have_nerd_font = true
vim.opt.number = true
vim.opt.relativenumber = true
vim.opt.mouse = '' -- keyboard-only; hardtime holds the same line
vim.opt.showmode = false -- the mode is already in the status line

vim.schedule(function() -- sync clipboard between OS and Neovim
  vim.opt.clipboard = 'unnamedplus'
end)

vim.opt.numberwidth = 5
vim.opt.fillchars:append { eob = ' ' } -- no ~ on empty lines
vim.opt.breakindent = true
vim.opt.breakindentopt = 'shift:2' -- indent for wrapped long lines (YAML/HCL)
vim.opt.undofile = true
vim.opt.ignorecase = true
vim.opt.smartcase = true -- case-sensitive once the search has a capital or \C
vim.opt.signcolumn = 'yes'
vim.opt.updatetime = 250
vim.opt.timeoutlen = 300
vim.opt.splitright = true
vim.opt.splitbelow = true
vim.opt.list = true
vim.opt.listchars = { tab = '» ', trail = '·', nbsp = '␣' }
vim.opt.inccommand = 'split' -- live preview of substitutions
vim.opt.cursorline = true
vim.opt.scrolloff = 10
vim.opt.sidescrolloff = 10
vim.opt.termguicolors = true
vim.opt.title = true
vim.opt.titlestring = [[nvim%{empty(expand('%')) || &filetype ==# 'oil' ? '' : ' · ' . expand('%:t')}]]
vim.opt.linebreak = true
vim.opt.ttimeoutlen = 10

vim.loader.enable()
vim.o.laststatus = 3
vim.o.cmdheight = 0

-- global float border (nvim 0.11+); explicit borders in blink/snacks override it
vim.o.winborder = 'rounded'

vim.opt.smoothscroll = true

-- Wrap comments at 80. Leave `colorcolumn` off in utility buffers; to restore a relative guide
-- use `vim.opt.colorcolumn = '+1'`.
vim.opt.textwidth = 80

-- NOTE: Remove `t` after ftplugins run so nonzero `textwidth` wraps comments, not code or
-- prose.
vim.api.nvim_create_autocmd('FileType', {
  group = vim.api.nvim_create_augroup('fo-no-autowrap-text', { clear = true }),
  callback = function()
    vim.opt_local.formatoptions:remove 't'
  end,
})

-- NOTE: `synmaxcol` limits legacy syntax, not Tree-sitter; Snacks handles large files.
vim.opt.synmaxcol = 300

vim.opt.redrawtime = 2000

vim.g.loaded_ruby_provider = 0
vim.g.loaded_perl_provider = 0
vim.g.loaded_node_provider = 0

vim.g.loaded_netrw = 1
vim.g.loaded_netrwPlugin = 1
vim.g.loaded_2html_plugin = 1
vim.g.loaded_tutor_mode_plugin = 1
vim.g.loaded_spellfile_plugin = 1
-- NOTE: Keep `:Man` available; `q` already closes man buffers.

vim.opt.shada = "'100,<50,s10,h"

-- NOTE: Put Mason tools on PATH before lazy plugins load.
vim.env.PATH = vim.fn.stdpath 'data' .. '/mason/bin:' .. vim.env.PATH
