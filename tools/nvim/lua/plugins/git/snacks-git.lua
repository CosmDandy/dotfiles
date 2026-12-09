-- NOTE: Lazy merges this Snacks spec with `ui/snacks.lua`.
return {
  'folke/snacks.nvim',
  opts = {
    -- NOTE: Keep LazyGit's theme; do not generate it from transparent Neovim colours.
    lazygit = {
      configure = false,
      win = { style = 'lazygit', border = 'rounded' },
    },
    gitbrowse = {
      notify = true,
      what = 'permalink',
    },
  },
  keys = require('config.keyboard').keys {
    {
      '<leader>gg',
      function()
        -- NOTE: Snacks bypasses the shell `lg` wrapper; choose the overlay from
        -- `vim.o.background`.
        local d = vim.fn.expand '~/.config/lazygit'
        local overlay = (vim.o.background == 'light') and 'theme-light.yml' or 'theme-dark.yml'
        Snacks.lazygit { args = { '--use-config-file=' .. d .. '/config.yml,' .. d .. '/' .. overlay } }
      end,
      desc = 'Lazy[G]it',
    },
    {
      '<leader>gy',
      mode = { 'n', 'v' },
      function()
        Snacks.gitbrowse {
          what = 'permalink',
          open = function(url)
            vim.fn.setreg('+', url)
            vim.notify('Copied: ' .. url, vim.log.levels.INFO, { title = 'gitbrowse' })
          end,
        }
      end,
      desc = '[G]it [y]ank permalink',
    },
    {
      '<leader>gY',
      mode = { 'n', 'v' },
      function()
        Snacks.gitbrowse { what = 'permalink' }
      end,
      desc = '[G]it open in browser',
    },
  },
}
