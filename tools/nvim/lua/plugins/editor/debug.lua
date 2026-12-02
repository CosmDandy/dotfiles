-- debug.lua
--
-- Shows how to use the DAP plugin to debug your code.
--
-- Primarily focused on configuring the debugger for Go, but can
-- be extended to other languages as well. That's why it's called
-- kickstart.nvim and not kitchen-sink.nvim ;)

return {
  'mfussenegger/nvim-dap',
  dependencies = {
    'rcarriga/nvim-dap-ui',
    'nvim-neotest/nvim-nio',
    'mason-org/mason.nvim',
    'theHamsta/nvim-dap-virtual-text',
    -- NOTE: lazy=true instead of ft= on the two adapters — as dependencies they load
    -- with nvim-dap on the first debug key, while ft= dragged nvim-dap and dap-ui into
    -- every .py/.go open (~12ms of the first screen, measured). Without any trigger a
    -- spec that has a config is loaded at startup, which cost 18ms on every start.
    {
      'mfussenegger/nvim-dap-python',
      lazy = true,
      config = function()
        -- the debugpy adapter comes from the mason venv; dap-python finds the python
        -- for the debugged program itself (project .venv / VIRTUAL_ENV)
        local path = vim.fn.stdpath 'data' .. '/mason/packages/debugpy/venv/bin/python'
        require('dap-python').setup(path)
        require('dap-python').test_runner = 'pytest'
      end,
    },
    {
      'leoluz/nvim-dap-go',
      lazy = true,
      config = function()
        -- No path argument, unlike dap-python above: delve comes from nixpkgs
        -- (platform/nix/home/default.nix), so dlv is on the ordinary PATH
        -- rather than buried in a mason package directory.
        require('dap-go').setup()
      end,
    },
  },
  keys = require('config.keyboard').keys {
    {
      '<F5>',
      function()
        require('dap').continue()
      end,
      desc = 'Start/Continue',
    },
    {
      '<F3>',
      function()
        require('dap').step_into()
      end,
      desc = 'Step Into',
    },
    {
      '<F6>',
      function()
        require('dap').step_over()
      end,
      desc = 'Step Over',
    },
    {
      '<F9>',
      function()
        require('dap').step_out()
      end,
      desc = 'Step Out',
    },
    {
      '<F8>',
      function()
        require('dap').terminate()
      end,
      desc = 'Terminate',
    },
    {
      '<F4>',
      function()
        require('dap').restart()
      end,
      desc = 'Restart',
    },
    {
      '<leader>b',
      function()
        require('dap').toggle_breakpoint()
      end,
      desc = '[b]reakpoint toggle',
    },
    {
      '<leader>B',
      function()
        require('dap').set_breakpoint(vim.fn.input 'Breakpoint condition: ')
      end,
      desc = '[B]reakpoint set',
    },
    {
      '<F7>',
      function()
        require('dapui').toggle()
      end,
      desc = 'See last session result.',
    },
    {
      '<leader>dc',
      function()
        require('dap').continue()
      end,
      desc = '[d]ebug [c]ontinue',
    },
    {
      '<leader>dv',
      function()
        require('dapui').float_element 'scopes'
      end,
      desc = '[d]ebug [v]ariables',
    },
    {
      '<leader>df',
      function()
        require('dapui').float_element 'stacks'
      end,
      desc = '[d]ebug [f]rames',
    },
    {
      '<leader>dt',
      function()
        -- One key, two runners: dap-python throws on a Go buffer, so the
        -- dispatch has to happen here rather than in two ft-scoped mappings.
        if vim.bo.filetype == 'go' then
          require('dap-go').debug_test()
        else
          require('dap-python').test_method()
        end
      end,
      desc = '[d]ebug [t]est method',
    },
    {
      '<leader>dT',
      function()
        require('dap-python').test_class()
      end,
      desc = '[d]ebug [T]est class',
    },
    {
      '<leader>dC',
      function()
        require('dap').run_to_cursor()
      end,
      desc = '[d]ebug run to [C]ursor',
    },
    {
      '<leader>dl',
      function()
        require('dap').run_last()
      end,
      desc = '[d]ebug run [l]ast',
    },
    {
      '<leader>de',
      function()
        require('dapui').eval()
      end,
      mode = { 'n', 'v' },
      desc = '[d]ebug [e]val expression',
    },
    {
      '<leader>dx',
      function()
        require('dap').set_exception_breakpoints { 'raised', 'uncaught' }
      end,
      desc = '[d]ebug e[x]ception breakpoints',
    },
    {
      '<leader>dL',
      function()
        require('dap').set_breakpoint(nil, nil, vim.fn.input 'Log point message: ')
      end,
      desc = '[d]ebug [L]og point',
    },
  },
  config = function()
    local dap = require 'dap'
    local dapui = require 'dapui'

    -- debugpy is installed by mason-tool-installer, so mason-nvim-dap is not needed

    require('nvim-dap-virtual-text').setup {
      -- only the differences from the upstream defaults:
      highlight_new_as_changed = true, -- новые переменные подсвечивать как изменённые
      commented = true, -- виртуальный текст в виде комментария
      only_first_definition = false, -- показывать у всех вхождений, не только первого
      all_references = true, -- показывать все ссылки
      virt_text_pos = 'eol', -- на 0.10+ дефолт 'inline', нам нужен eol
    }

    dapui.setup {
      -- empty icons mean no fold glyphs (the default is triangles)
      icons = {
        collapsed = '',
        current_frame = '',
        expanded = '',
      },
      -- custom pane proportions (the default is an even 0.25)
      layouts = {
        {
          elements = {
            { id = 'scopes', size = 0.4 },
            { id = 'breakpoints', size = 0.15 },
            { id = 'stacks', size = 0.25 },
            { id = 'watches', size = 0.2 },
          },
          position = 'left',
          size = 40,
        },
        {
          elements = {
            { id = 'repl', size = 0.5 },
            { id = 'console', size = 0.5 },
          },
          position = 'bottom',
          size = 15,
        },
      },
      render = { max_value_lines = 100 }, -- остальное (controls/floating/mappings/expand_lines) = дефолт
    }

    -- NOTE: .vscode/launch.json is read on demand, so the manual (deprecated)
    -- load_launchjs is gone. A hand-written dap.configurations.python is gone too — its
    -- 'Local Python' entry conflicted with what dap-python registers.

    -- Change breakpoint icons
    vim.api.nvim_set_hl(0, 'DapBreak', { fg = '#e51400' })
    vim.api.nvim_set_hl(0, 'DapStop', { fg = '#ffcc00' })
    vim.api.nvim_set_hl(0, 'DapContinue', { fg = '#00ff00' })
    vim.api.nvim_set_hl(0, 'DapLogPoint', { fg = '#00bfff' })
    local breakpoint_icons = vim.g.have_nerd_font
        and { Breakpoint = '', BreakpointCondition = '', BreakpointRejected = '', LogPoint = '', Stopped = '' }
      or { Breakpoint = '●', BreakpointCondition = '⊜', BreakpointRejected = '⊘', LogPoint = '◆', Stopped = '⭔' }
    for type, icon in pairs(breakpoint_icons) do
      local tp = 'Dap' .. type
      local hl = (type == 'Stopped') and 'DapStop' or 'DapBreak'
      vim.fn.sign_define(tp, { text = icon, texthl = hl, numhl = hl })
    end

    dap.listeners.after.event_initialized['dapui_config'] = dapui.open
    dap.listeners.before.event_terminated['dapui_config'] = dapui.close
    dap.listeners.before.event_exited['dapui_config'] = dapui.close
  end,
}
