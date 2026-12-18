local function plain_lines(opts)
  local items = {}
  for lnum, line in ipairs(vim.api.nvim_buf_get_lines(opts.buf, 0, -1, false)) do
    items[lnum] = { buf = opts.buf, text = line, pos = { lnum, (line:find '%S' or 1) - 1 } }
  end
  return items
end

return {
  'folke/snacks.nvim',
  keys = require('config.keyboard').keys {
    {
      '<leader>gf',
      function()
        Snacks.picker.git_log_file()
      end,
      desc = '[f]ile history',
    },
    {
      '<leader>gh',
      function()
        Snacks.picker.git_log()
      end,
      desc = 'commits [h]istory',
    },
    {
      '<leader>gc',
      function()
        Snacks.picker.git_branches()
      end,
      desc = '[c]hange branches',
    },
    {
      '<leader>gw',
      function()
        Snacks.picker.git_status()
      end,
      desc = 'git status ([w]orking tree)',
    },
    {
      '<leader>gx',
      function()
        Snacks.picker.git_diff()
      end,
      desc = 'git diff hunks',
    },
    {
      '<leader>gz',
      function()
        Snacks.picker.git_stash()
      end,
      desc = 'git stash',
    },
    {
      '<leader>st',
      function()
        Snacks.picker.todo_comments()
      end,
      desc = '[t]odo',
    },

    {
      '<leader>sh',
      function()
        Snacks.picker.search_history()
      end,
      desc = '[h]istory',
    },
    {
      '<leader>s:',
      function()
        Snacks.picker.commands()
      end,
      desc = '[:] Command palette',
    },
    {
      '<leader>s;',
      function()
        Snacks.picker.command_history()
      end,
      desc = '[;] Command history',
    },
    {
      '<leader>sH',
      function()
        Snacks.picker.help()
      end,
      desc = '[H]elp',
    },
    {
      '<leader>sk',
      function()
        Snacks.picker.keymaps()
      end,
      desc = '[K]eymaps',
    },
    {
      '<leader>sf',
      function()
        Snacks.picker.files()
      end,
      desc = '[F]iles',
    },
    {
      '<leader>s?',
      function()
        Snacks.picker.pickers()
      end,
      desc = 'Pickers',
    },
    {
      '<leader>sw',
      function()
        Snacks.picker.grep_word()
      end,
      mode = { 'n', 'x' },
      desc = '[W]ord',
    },
    {
      '<leader>sg',
      function()
        Snacks.picker.grep()
      end,
      desc = '[G]rep',
    },
    {
      '<leader>sd',
      function()
        Snacks.picker.diagnostics()
      end,
      desc = '[D]iagnostics',
    },
    {
      '<leader>sl',
      function()
        Snacks.picker.lsp_config()
      end,
      desc = '[L]SP config',
    },

    {
      ']]',
      function()
        Snacks.words.jump(1, true)
      end,
      desc = 'Next reference',
    },
    {
      '[[',
      function()
        Snacks.words.jump(-1, true)
      end,
      desc = 'Prev reference',
    },
    {
      '<leader>sr',
      function()
        Snacks.picker.resume()
      end,
      desc = '[R]esume',
    },
    {
      '<leader>sm',
      function()
        Snacks.picker.marks()
      end,
      desc = '[M]arks',
    },
    {
      '<leader>s.',
      function()
        Snacks.picker.recent()
      end,
      desc = '[.] Recent Files',
    },
    {
      '<leader>sn',
      function()
        Snacks.picker.files { cwd = vim.fn.stdpath 'config' }
      end,
      desc = '[N]eovim files',
    },

    {
      '<leader><leader>',
      function()
        Snacks.picker.buffers()
      end,
      desc = '[ ] Buffers',
    },
    {
      '<leader>/',
      function()
        local buf = vim.api.nvim_get_current_buf()
        if vim.api.nvim_buf_line_count(buf) >= 1000 then
          Snacks.picker.lines { buf = buf, finder = plain_lines }
        else
          Snacks.picker.lines()
        end
      end,
      desc = '[/] Search in buffer',
    },
    {
      '<leader>s/',
      function()
        Snacks.picker.grep_buffers()
      end,
      desc = '[/] in Open Files',
    },

    {
      '<leader>ss',
      function()
        Snacks.picker.smart()
      end,
      desc = '[S]mart open (frecency)',
    },
    {
      '<leader>su',
      function()
        Snacks.picker.undo()
      end,
      desc = '[U]ndo history',
    },
    {
      '<leader>gl',
      function()
        Snacks.picker.git_log_line()
      end,
      desc = '[l]ine history (blame)',
    },
    {
      '<leader>sc',
      function()
        Snacks.picker.lsp_incoming_calls()
      end,
      desc = '[c]alls incoming',
    },
    {
      '<leader>sC',
      function()
        Snacks.picker.lsp_outgoing_calls()
      end,
      desc = '[C]alls outgoing',
    },
    {
      '<leader>sR',
      function()
        Snacks.picker.registers()
      end,
      desc = '[R]egisters',
    },

    -- Keep symbols under Search; workspace symbols query the server as you type.
    {
      '<leader>so',
      function()
        Snacks.picker.lsp_symbols()
      end,
      desc = '[o]utline документа',
    },
    {
      '<leader>sS',
      function()
        Snacks.picker.lsp_workspace_symbols()
      end,
      desc = '[S]ymbols проекта',
    },
    -- Use Tree-sitter symbols when LSP has none, including HCL, Go templates and CSV.
    {
      '<leader>sT',
      function()
        Snacks.picker.treesitter()
      end,
      desc = '[T]reesitter символы',
    },

    {
      '<leader>nh',
      function()
        Snacks.notifier.show_history()
      end,
      desc = 'Notification [h]istory',
    },
    {
      '<leader>nd',
      function()
        Snacks.notifier.hide()
      end,
      desc = '[d]ismiss notifications',
    },
  },
}
