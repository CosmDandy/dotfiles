local detail = false

return {
  'stevearc/oil.nvim',
  ---@module 'oil'
  ---@type oil.SetupOpts
  opts = {
    watch_for_changes = true,
    delete_to_trash = false,
    skip_confirm_for_simple_edits = true,
    -- Notify LSP on file moves so imports and references can follow.
    lsp_file_methods = { autosave_changes = true },
    view_options = {
      show_hidden = true,
      natural_order = true,
    },
    keymaps = {
      -- NOTE: Reserve `<C-h>` for pane navigation; Oil's default opens a horizontal split.
      ['<C-h>'] = false,
      ['<C-p>'] = 'actions.preview', -- preview without opening
      -- gd toggles the detail view (permissions/size/mtime)
      ['gd'] = {
        desc = 'Toggle detail view',
        callback = function()
          detail = not detail
          if detail then
            require('oil').set_columns { 'icon', 'permissions', 'size', 'mtime' }
          else
            require('oil').set_columns { 'icon' }
          end
        end,
      },
    },
  },
  config = function(_, opts)
    local keyboard = require 'config.keyboard'
    opts.keymaps[keyboard.to_graphite 'gd'] = vim.tbl_extend('force', opts.keymaps.gd, { desc = 'which_key_ignore' })
    require('oil').setup(opts)

    -- Add `.gitkeep` so a new empty directory can be committed.
    vim.api.nvim_create_autocmd('User', {
      pattern = 'OilActionsPost',
      callback = function(event)
        if event.data.err then
          return
        end
        for _, action in ipairs(event.data.actions or {}) do
          if action.type == 'create' and action.entry_type == 'directory' then
            local scheme, dir = require('oil.util').parse_url(action.url)
            -- Local adapters only: remote paths are not local filesystem paths.
            if scheme == 'oil://' and dir then
              local path = vim.fn.fnamemodify(vim.uri_decode(dir), ':p') .. '.gitkeep'
              if vim.fn.filereadable(path) == 0 then
                vim.fn.writefile({}, path)
              end
            end
          end
        end
      end,
    })
  end,
  dependencies = {
    { 'echasnovski/mini.icons', opts = {} },
  },
  keys = require('config.keyboard').keys {
    {
      '\\',
      function()
        require('oil').open()
      end,
      desc = 'Open oil.nvim',
      silent = true,
    },
  },
  lazy = false,
}
