return {
  'folke/flash.nvim',
  ---@type Flash.Config
  opts = {
    search = { multi_window = true },
    remote_op = { restore = true },
    label = {
      current = true, -- подсвечивать и совпадение под курсором
      rainbow = { enabled = true, shade = 5 }, -- цветные лейблы по дистанции — читаются легче
    },
    modes = {
      search = { enabled = false },
      char = {
        jump_labels = true,
        label = { exclude = 'yhaeirdc' }, -- не занимать лейблами nav-клавиши Graphite (y/h/a/e) и операторы i/r/d/c
        -- NOTE: Keep counted motions and macros free of jump labels.
        config = function(opts)
          opts.jump_labels = opts.jump_labels and vim.v.count == 0 and vim.fn.reg_executing() == '' and vim.fn.reg_recording() == ''
        end,
      },
    },
  },
  -- stylua: ignore
  keys = require('config.keyboard').keys {
    -- Start with the Flash key, then alternate hands.
    {
      "s",
      mode = { "n", "x", "o" },
      function() require("flash").jump({ labels = 'shtarenigybldwzfoujqxmcvkp' }) end,
      desc = "Flash",
    },
    { "S",     mode = { "n", "x", "o" }, function() require("flash").treesitter() end,        desc = "Flash Treesitter" },
    { "r",     mode = "o",               function() require("flash").remote() end,            desc = "Remote Flash" },
    { "R",     mode = { "o", "x" },      function() require("flash").treesitter_search() end, desc = "Treesitter Search" },
    { "<c-s>", mode = { "c" },           function() require("flash").toggle() end,            desc = "Toggle Flash Search" },
  },
}
