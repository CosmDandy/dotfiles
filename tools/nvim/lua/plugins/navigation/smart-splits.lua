-- Resize borders with y/h/a/e, matching tmux; built-in resize changes window size instead.
-- smart-splits hands off at the tmux edge. Read keys directly because which-key is disabled in
-- utility buffers, and feed unmatched input back to the editor.
local keyboard = require 'config.keyboard'
local DIRS = { y = 'left', h = 'down', a = 'up', e = 'right' }

local function resize_mode()
  local ss = require 'smart-splits'
  while true do
    vim.api.nvim_echo({ { 'RESIZE', 'WarningMsg' }, { '  y/h/a/e · Esc' } }, false, {})
    local ok, ch = pcall(vim.fn.getcharstr)
    vim.api.nvim_echo({ { '' } }, false, {})
    local key = ok and keyboard.to_abc(ch)
    if not key or key == '\27' or key == 'q' then
      return
    end
    local dir = DIRS[key]
    if not dir then
      vim.api.nvim_feedkeys(ch, 'n', ch:byte(1) ~= 0x80)
      return
    end
    ss['resize_' .. dir]()
    vim.cmd.redraw()
  end
end

return {
  'mrjones2014/smart-splits.nvim',
  opts = { multiplexer_integration = 'tmux' },
  keys = keyboard.keys {
    { '<C-w>R', resize_mode, desc = 'Resize mode' },
  },
}
