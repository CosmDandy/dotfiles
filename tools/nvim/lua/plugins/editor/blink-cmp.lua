-- Home Manager ships the plugin and its matching native library together.
local packaged = vim.uv.fs_realpath(vim.fn.stdpath 'data' .. '/nix-plugins/blink.cmp')
return {
  'saghen/blink.cmp',
  dir = packaged,
  lazy = false,
  version = '1.*',
  -- Blink reads friendly-snippets from the runtime path; no separate snippet engine is needed.
  dependencies = {
    'rafamadriz/friendly-snippets',
  },

  ---@module 'blink.cmp'
  ---@type blink.cmp.Config
  opts = {
    keymap = {
      preset = 'default',
      ['<Tab>'] = { 'accept', 'snippet_forward', 'fallback' },
      ['<S-Tab>'] = { 'snippet_backward', 'fallback' },
      ['<C-n>'] = { 'select_next', 'fallback' },
      ['<C-p>'] = { 'select_prev', 'fallback' },
      ['<C-l>'] = { 'snippet_forward', 'fallback' },
      ['<C-j>'] = { 'snippet_backward', 'fallback' },
    },

    snippets = { preset = 'default' },

    sources = {
      default = { 'lsp', 'path', 'snippets', 'lazydev', 'buffer' },
      providers = {
        lsp = { fallbacks = {} },
        lazydev = {
          name = 'LazyDev',
          module = 'lazydev.integrations.blink',
          score_offset = 100,
        },
        -- Reuse YAML snippets in Helm templates.
        snippets = {
          opts = {
            extended_filetypes = { helm = { 'yaml' } },
          },
        },
        -- Resolve paths from the project root for monorepos.
        path = {
          fallbacks = {},
          opts = {
            get_cwd = function(_)
              return vim.fn.getcwd()
            end,
          },
        },
        buffer = {
          min_keyword_length = 2,
          score_offset = -3,
          opts = {
            get_bufnrs = function()
              return vim.tbl_filter(function(b)
                return vim.bo[b].buftype == '' and vim.api.nvim_buf_is_loaded(b)
              end, vim.api.nvim_list_bufs())
            end,
          },
        },
      },
    },

    completion = {
      accept = { auto_brackets = { enabled = true } },
      list = { selection = { preselect = true, auto_insert = false } },
      menu = {
        border = 'rounded',
        scrollbar = false,
        draw = {
          columns = {
            { 'kind_icon', 'label', 'label_description', gap = 1 },
            { 'kind', 'source_name', gap = 1 },
          },
        },
      },
      documentation = {
        auto_show = false,
        window = {
          border = 'rounded',
          direction_priority = {
            menu_north = { 'e', 'w' },
            menu_south = { 'e', 'w' },
          },
        },
      },
    },

    signature = {
      enabled = true,
      window = { border = 'rounded' },
    },

    fuzzy = {
      -- An older generation can use its existing Lazy checkout until the next switch.
      implementation = packaged and 'rust' or 'lua',
      prebuilt_binaries = { download = false },
      sorts = { 'exact', 'score', 'sort_text' },
    },
  },
  opts_extend = { 'sources.default' },
}
