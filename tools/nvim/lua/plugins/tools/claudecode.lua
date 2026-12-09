-- Move the existing Claude tmux pane without restarting its process or IDE connection.
local pane_script = vim.env.HOME .. '/.dotfiles/tools/tmux/claude-pane.sh'

local function pane(action)
  if not vim.env.TMUX or vim.fn.executable(pane_script) ~= 1 then
    return
  end
  local cmd = { pane_script, action }
  if vim.env.TMUX_PANE then
    -- NOTE: Target Neovim's pane, not the active pane, which may be Claude.
    table.insert(cmd, vim.env.TMUX_PANE)
  end
  vim.system(cmd)
end

local tmux_provider = {
  setup = function() end,
  -- Show without focusing when the plugin requests it.
  open = function(_, _, _, focus)
    pane(focus == false and 'show' or 'focus')
  end,
  close = function()
    pane 'hide'
  end,
  simple_toggle = function()
    pane 'toggle'
  end,
  focus_toggle = function()
    pane 'focus_toggle'
  end,
  ensure_visible = function()
    pane 'show'
  end,
  -- There is no Neovim terminal buffer for `ClaudeCodeSendText`.
  get_active_bufnr = function()
    return nil
  end,
  -- NOTE: Always report available to prevent native fallback from launching a second Claude.
  -- Outside tmux the provider is a no-op.
  is_available = function()
    return true
  end,
}

return {
  'coder/claudecode.nvim',
  -- NOTE: Start the IDE websocket and lock file for external Claude on `VeryLazy`, off
  -- synchronous startup.
  event = 'VeryLazy',
  opts = {
    terminal = {
      provider = tmux_provider,
    },
    track_selection = true,
    focus_after_send = true,
    diff_opts = {
      layout = 'vertical',
      open_in_new_tab = false,
      keep_terminal_focus = false,
      on_new_file_reject = 'close_window',
    },
  },
  keys = require('config.keyboard').keys {
    { '<leader>a', nil, desc = 'AI/Claude Code' },
    { '<leader>am', '<cmd>ClaudeCodeSelectModel<cr>', desc = 'Select model' },
    { '<leader>ab', '<cmd>ClaudeCodeAdd %<cr>', desc = 'Add current buffer' },
    { '<leader>ac', '<cmd>ClaudeCode<cr>', desc = 'Toggle Claude pane in split' },
    { '<leader>af', '<cmd>ClaudeCodeFocus<cr>', desc = 'Focus Claude pane' },
    { '<leader>as', '<cmd>.ClaudeCodeSend<cr>', desc = 'Send current line' },
    { '<leader>as', '<cmd>ClaudeCodeSend<cr>', mode = 'v', desc = 'Send to Claude' },
    {
      '<leader>as',
      '<cmd>ClaudeCodeTreeAdd<cr>',
      desc = 'Add file',
      ft = 'oil',
    },
    { '<leader>aa', '<cmd>ClaudeCodeDiffAccept<cr>', desc = 'Accept diff' },
    { '<leader>ad', '<cmd>ClaudeCodeDiffDeny<cr>', desc = 'Deny diff' },
    { '<leader>aS', '<cmd>ClaudeCodeStatus<cr>', desc = 'Connection status' },
    { '<leader>ax', '<cmd>ClaudeCodeCloseAllDiffs<cr>', desc = 'Close all diffs' },
  },
}
