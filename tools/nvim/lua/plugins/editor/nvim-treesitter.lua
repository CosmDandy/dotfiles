return {
  {
    'nvim-treesitter/nvim-treesitter',
    branch = 'main',
    lazy = false,
    build = ':TSUpdate',
    -- Keep textobject queries for mini.ai.
    dependencies = {
      { 'nvim-treesitter/nvim-treesitter-textobjects', branch = 'main' },
    },
    config = function()
      local ts = require 'nvim-treesitter'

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
      -- NOTE: Wait for parser installation headlessly so image builds and activation do not
      -- exit mid-compile.
      pcall(function()
        local handle = ts.install(ensure)
        if handle and #vim.api.nvim_list_uis() == 0 then
          handle:wait(600000)
        end
      end)

      -- NOTE: Map filetypes whose names differ from the installed Jinja parser.
      pcall(vim.treesitter.language.register, 'jinja', { 'jinja2', 'htmldjango' })

      -- Core handles highlighting and folds; the plugin supplies parsers, queries and
      -- indentation.

      -- NOTE: The main branch no longer provides incremental selection. Reset each buffer's
      -- stack when Visual mode ends.
      local sel_stack = {}
      -- NOTE: Ignore our own mode transitions so reselecting a range does not clear the stack.
      local ts_internal = false

      local function select_range(sr, sc, er, ec)
        -- NOTE: Convert zero-based, end-exclusive ranges to Visual endpoints; end column zero
        -- means the previous line's end.
        if ec == 0 and er > 0 then
          er = er - 1
          ec = #vim.fn.getline(er + 1)
        end
        ts_internal = true
        if vim.fn.mode():match '[vV\22]' then
          vim.cmd 'normal! \27'
        end
        vim.api.nvim_win_set_cursor(0, { sr + 1, sc })
        vim.cmd 'normal! v'
        vim.api.nvim_win_set_cursor(0, { er + 1, math.max(ec - 1, 0) })
        ts_internal = false
      end

      local function ts_expand()
        local buf = vim.api.nvim_get_current_buf()
        local st = sel_stack[buf]
        local node
        if not st or #st == 0 then
          st = {}
          sel_stack[buf] = st
          node = vim.treesitter.get_node()
        else
          -- NOTE: Skip ancestors with the same range so expansion always changes the selection.
          local prev = st[#st]
          node = prev
          repeat
            node = node:parent()
          until not node or not vim.deep_equal({ node:range() }, { prev:range() })
        end
        if not node then
          return
        end
        table.insert(st, node)
        select_range(node:range())
      end

      local function ts_shrink()
        local buf = vim.api.nvim_get_current_buf()
        local st = sel_stack[buf]
        if not st or #st < 2 then
          return
        end
        table.remove(st)
        select_range(st[#st]:range())
      end

      vim.keymap.set({ 'n', 'x' }, '<C-space>', ts_expand, { desc = 'Расширить выделение по дереву' })
      vim.keymap.set('x', '<BS>', ts_shrink, { desc = 'Сузить выделение по дереву' })

      vim.api.nvim_create_autocmd('ModeChanged', {
        group = vim.api.nvim_create_augroup('treesitter-incremental', { clear = true }),
        pattern = '[vV\22]*:[^vV\22]*',
        callback = function(args)
          if not ts_internal then
            sel_stack[args.buf] = nil
          end
        end,
      })

      vim.api.nvim_create_autocmd('FileType', {
        group = vim.api.nvim_create_augroup('treesitter-features', { clear = true }),
        callback = function(args)
          local buf = args.buf
          local ft = vim.bo[buf].filetype
          if ft == '' then
            return
          end
          -- NOTE: Defer the initial parser load and highlight off synchronous `FileType`.
          local win = vim.api.nvim_get_current_win()
          vim.schedule(function()
            if not vim.api.nvim_buf_is_valid(buf) then
              return
            end
            local lang = vim.treesitter.language.get_lang(ft) or ft
            if pcall(vim.treesitter.start, buf, lang) then
              -- After scheduling, recheck the window and buffer; window-local buffer options
              -- require the current buffer (`0`).
              if vim.api.nvim_win_is_valid(win) and vim.api.nvim_win_get_buf(win) == buf then
                vim.wo[win][0].foldmethod = 'expr'
                local direct = vim.fn.has 'nvim-0.13' == 1 and vim.api.nvim_buf_line_count(buf) >= 1000
                vim.wo[win][0].foldexpr = direct and vim.treesitter.foldexpr or 'v:lua.vim.treesitter.foldexpr()'
                vim.wo[win][0].foldlevel = 99
              end
              local indent = vim.bo[buf].indentexpr
              if (ft == 'yaml' or ft == 'lua') and vim.api.nvim_buf_line_count(buf) >= 1000 and indent ~= '' then
                if ft == 'yaml' then
                  vim.bo[buf].indentexpr = [[getline(v:lnum) =~# '^\%(---\|\.\.\.\)\%(\s\|$\)' ? 0 : ]] .. indent
                end
              else
                vim.bo[buf].indentexpr = "v:lua.require'nvim-treesitter'.indentexpr()"
              end
            end
          end)
        end,
      })
    end,
  },
}
