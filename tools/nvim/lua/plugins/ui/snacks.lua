-- NOTE: returns a fresh table on every call, so the sources below share no references.
local function vertical(preview_ratio)
  return {
    layout = {
      layout = {
        box = 'vertical',
        width = 0.9,
        height = 0.9,
        border = true,
        title = '{title} {live} {flags}',
        title_pos = 'center',
        { win = 'input', height = 1, border = 'bottom' },
        { win = 'list', border = 'none' },
        { win = 'preview', title = '{preview}', height = preview_ratio, border = 'top' },
      },
    },
  }
end

local function select()
  return { layout = { preset = 'select', layout = { width = 0.6, height = 0.5 } } }
end

local exclude = {
  '.git',
  'node_modules',
  '__pycache__',
  '*.pyc',
  '.venv',
  'venv',
  '*.min.js',
  '*.min.css',
  'var',
  '*.egg-info',
}
local function with_exclude(cfg)
  cfg.exclude = exclude
  return cfg
end

return {
  'folke/snacks.nvim',
  priority = 1000,
  lazy = false,
  ---@type snacks.Config
  opts = {
    bigfile = {
      enabled = true,
      notify = true,
      size = 1.5 * 1024 * 1024,
    },
    -- NOTE: Leave inline images off; recheck Tree-sitter range compatibility before enabling on
    -- 0.12.
    image = { enabled = false },
    quickfile = { enabled = true },
    input = { enabled = true },
    -- NOTE: The default filter leaves terminal scrolling to the terminal application.
    scroll = { enabled = true },
    words = { enabled = true },
    scope = { enabled = true },
    notifier = {
      enabled = true,
      timeout = 3000,
      style = 'compact',
      top_down = true,
    },
    styles = {
      notification = {
        border = 'rounded',
        wo = { winblend = 0 },
      },
      notification_history = {
        border = 'rounded',
        wo = { winblend = 0 },
      },
    },
    dashboard = {
      enabled = true,
      preset = {
        header = ' GO BIG OR GO HOME',
      },
      sections = {
        { section = 'header' },
        function()
          local stats = require('lazy').stats()
          return {
            align = 'center',
            padding = 1,
            text = { { ('◎ %dms'):format(math.floor(stats.startuptime + 0.5)), hl = 'SnacksDashboardFooter' } },
          }
        end,
      },
    },
    picker = {
      enabled = true,
      ui_select = true, -- replaces vim.ui.select
      -- frecency floats frequently and recently opened files to the top
      matcher = { frecency = true },
      formatters = {
        file = {
          filename_first = true,
          truncate = 80,
        },
      },
      sources = {
        files = with_exclude(vertical(0.6)),
        grep = with_exclude(vertical(0.6)),
        grep_buffers = with_exclude(vertical(0.6)),
        grep_word = with_exclude(vertical(0.6)),
        diagnostics = vertical(0.6),
        git_log = vertical(0.6),
        git_log_file = vertical(0.8),
        git_branches = vertical(0.6),
        marks = { layout = { preset = 'dropdown' } },
        buffers = select(),
        recent = select(),
        pickers = select(),
        keymaps = select(),
        search_history = select(),
        lines = vertical(0.6),
        help = { layout = { preset = 'default' } },
        -- NOTE: Keep all symbol kinds for config files; the default filter hides keys, objects
        -- and variables.
        lsp_symbols = {
          layout = { preset = 'default' },
          -- NOTE: Symbol filters match exact filetypes, including compound YAML types and
          -- `terraform-vars`.
          filter = {
            yaml = true,
            ['yaml.ansible'] = true,
            ['yaml.docker-compose'] = true,
            ['yaml.helm-values'] = true,
            json = true,
            terraform = true,
            ['terraform-vars'] = true,
            helm = true,
            dockerfile = true,
          },
        },
        lsp_workspace_symbols = vertical(0.5),
        lsp_incoming_calls = { layout = { preset = 'default' } },
        lsp_outgoing_calls = { layout = { preset = 'default' } },
        treesitter = { layout = { preset = 'default' } },
        registers = { layout = { preset = 'dropdown' } },
        git_status = vertical(0.6),
        git_diff = vertical(0.7),
      },
    },
    indent = {
      -- NOTE: Disable automatic setup; the hook below enables indent after the first read.
      enabled = false,
      indent = {
        char = '┊',
        hl = 'SnacksIndent',
      },
      scope = {
        enabled = true,
        char = '│',
        underline = false,
        hl = {
          'SnacksIndent1',
          'SnacksIndent2',
          'SnacksIndent3',
          'SnacksIndent4',
          'SnacksIndent5',
          'SnacksIndent6',
        },
      },
      chunk = { enabled = false },
      animate = { enabled = false },
      filter = function(buf)
        local ft = vim.bo[buf].filetype
        local excluded = {
          help = true,
          dashboard = true,
          lazy = true,
          mason = true,
          oil = true,
        }
        return vim.g.snacks_indent ~= false and vim.b[buf].snacks_indent ~= false and not excluded[ft]
      end,
    },
  },
  config = function(_, opts)
    require('snacks').setup(opts)
    -- Schedule indent after the first read to keep the initial scope parse off the first-draw
    -- path.
    vim.api.nvim_create_autocmd('BufReadPost', {
      group = vim.api.nvim_create_augroup('snacks-indent-deferred', { clear = true }),
      once = true,
      callback = function()
        vim.schedule(function()
          Snacks.config.indent.enabled = true
          Snacks.indent.enable()
        end)
      end,
    })
  end,
}
