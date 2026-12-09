return {
  {
    'folke/lazydev.nvim',
    ft = 'lua',
    opts = {
      library = {
        { path = '${3rd}/luv/library', words = { 'vim%.uv' } },
      },
    },
  },

  {
    'mason-org/mason.nvim',
    cmd = 'Mason',
    keys = require('config.keyboard').keys { { '<leader>cm', '<cmd>Mason<cr>', desc = 'Mason' } },
    opts = {
      ui = {
        border = 'rounded',
        width = 0.8,
        height = 0.8,
      },
    },
  },

  -- NOTE: Load Mason's installer via commands, not as an LSP dependency; activation invokes
  -- `:MasonToolsInstallSync`.
  {
    'WhoIsSethDaniel/mason-tool-installer.nvim',
    dependencies = { 'mason-org/mason.nvim' },
    cmd = { 'MasonToolsInstall', 'MasonToolsInstallSync', 'MasonToolsUpdate', 'MasonToolsUpdateSync', 'MasonToolsClean' },
    config = function()
      -- Mason package names, NOT lspconfig names.
      local ensure_installed = {
        'basedpyright',
        'lua-language-server',
        'json-lsp',
        'yaml-language-server',
        'bash-language-server',
        'dockerfile-language-server',
        'docker-compose-language-service',
        'marksman',
        -- NOTE: Use Nix for `nil` where installed; Mason's build requires Cargo.
        'debugpy',
        'ruff',
        'mypy',
        'luacheck',
        'hadolint',
        'yamllint',
        'shellcheck',
        'stylua',
        'yamlfmt',
        'shfmt',
      }

      -- Skip IaC tools in `core`; Mason builds jsonnet-language-server with Go, which is not in
      -- that profile.
      local iac_tools = {
        'terraform-ls',
        'ansible-language-server',
        'helm-ls',
        'jsonnet-language-server',
        'tflint',
        'ansible-lint',
      }
      local profile_file = vim.fn.expand '~/.dotfiles-profile'
      local profile = ''
      if vim.fn.filereadable(profile_file) == 1 then
        profile = vim.trim(vim.fn.readfile(profile_file)[1] or '')
      end
      if profile ~= 'core' then
        vim.list_extend(ensure_installed, iac_tools)
      end

      -- NOTE: On Linux use Nix linters for both shell and editor. Mason shadows them and its
      -- luacheck wrapper can retain a GC'd store path. Keep Mason on macOS.
      if vim.fn.has 'linux' == 1 then
        local from_nix = {
          ruff = true,
          yamllint = true,
          shellcheck = true,
          luacheck = true,
          tflint = true,
          ['ansible-lint'] = true,
        }
        ensure_installed = vim.tbl_filter(function(name)
          return not from_nix[name]
        end, ensure_installed)
      end

      require('mason-tool-installer').setup {
        ensure_installed = ensure_installed,
        auto_update = false,
        -- NOTE: Activation already runs `:MasonToolsInstallSync`; do not repeat package checks
        -- on startup.
        run_on_start = false,
      }
    end,
  },

  {
    'neovim/nvim-lspconfig',
    event = { 'BufReadPre', 'BufNewFile' },
    dependencies = {
      -- version=false because the latest tag is stale
      { 'b0o/schemastore.nvim', version = false },
    },
    config = function()
      local set_keymap = require('config.keyboard').map
      vim.api.nvim_create_autocmd('LspAttach', {
        group = vim.api.nvim_create_augroup('lsp-attach', { clear = true }),
        callback = function(event)
          local map = function(keys, func, desc, mode)
            mode = mode or 'n'
            set_keymap(mode, keys, func, { buffer = event.buf, desc = 'LSP: ' .. desc })
          end

          map('gd', function()
            Snacks.picker.lsp_definitions()
          end, '[G]oto [D]efinition')
          map('gr', function()
            Snacks.picker.lsp_references()
          end, '[G]oto [R]eferences')
          map('gI', function()
            Snacks.picker.lsp_implementations()
          end, '[G]oto [I]mplementation')
          map('<leader>D', function()
            Snacks.picker.lsp_type_definitions()
          end, 'Type [D]efinition')

          map('<leader>rn', vim.lsp.buf.rename, '[R]e[n]ame')
          map('<leader>ca', vim.lsp.buf.code_action, '[C]ode [A]ction', { 'n', 'x' })
          map('gD', vim.lsp.buf.declaration, '[G]oto [D]eclaration')

          map('K', function()
            vim.lsp.buf.hover { border = 'rounded', max_width = 80, max_height = 25 }
          end, 'Hover Documentation')
          map('<leader>k', vim.lsp.buf.signature_help, 'Signature Help')

          map(']d', function()
            vim.diagnostic.jump { count = 1 }
          end, 'Next [D]iagnostic')
          map('[d', function()
            vim.diagnostic.jump { count = -1 }
          end, 'Previous [D]iagnostic')

          -- NOTE: Use the shared restart helper: the old command is unavailable on 0.12, and
          -- built-in restart can stall on terraform-ls.
          map('<leader>lr', function()
            require 'config.lsp_restart'(vim.lsp.get_clients { bufnr = 0 })
          end, '[L]SP [R]estart')

          local client = vim.lsp.get_client_by_id(event.data.client_id)

          if client and client:supports_method(vim.lsp.protocol.Methods.textDocument_inlayHint) then
            map('<leader>th', function()
              vim.lsp.inlay_hint.enable(not vim.lsp.inlay_hint.is_enabled { bufnr = event.buf })
            end, '[T]oggle Inlay [H]ints')
          end

          if client and client:supports_method(vim.lsp.protocol.Methods.textDocument_codeLens) then
            vim.lsp.codelens.enable(true, { bufnr = event.buf })
          end
        end,
      })

      vim.diagnostic.config {
        signs = false,
        virtual_text = false,
        float = {
          border = 'rounded',
          source = true,
          header = '',
          focusable = false,
        },
        virtual_lines = true,
        severity_sort = true,
        -- NOTE: Leave `update_in_insert` off: rebuilding diagnostic blocks on each edit adds
        -- work and flicker.
      }

      -- In current-line mode, wait for the cursor to rest before expanding diagnostics to avoid
      -- viewport jumps.
      local vl_auto = true
      local vl_all = true
      local vl_shown = false
      local vl_timer = assert((vim.uv or vim.loop).new_timer())
      vim.api.nvim_create_autocmd({ 'CursorMoved', 'CursorMovedI' }, {
        group = vim.api.nvim_create_augroup('diag-vlines-delay', { clear = true }),
        callback = function()
          if vl_all or not vl_auto then
            return
          end
          if vl_shown then
            vl_shown = false
            vim.diagnostic.config { virtual_lines = false }
          end
          vl_timer:stop()
          vl_timer:start(
            500,
            0,
            vim.schedule_wrap(function()
              vl_shown = true
              vim.diagnostic.config { virtual_lines = { current_line = true } }
            end)
          )
        end,
      })

      set_keymap('n', '<leader>tD', function()
        vl_all = not vl_all
        vl_timer:stop()
        vl_shown = false
        if vl_all then
          vim.diagnostic.config { virtual_lines = true }
        else
          vim.diagnostic.config { virtual_lines = vl_auto and { current_line = true } or false }
        end
      end, { desc = '[T]oggle expand all [D]iagnostics' })

      set_keymap('n', '<leader>td', function()
        vl_auto = not vl_auto
        if not vl_auto then
          vl_timer:stop()
          vl_shown = false
          if not vl_all then
            vim.diagnostic.config { virtual_lines = false }
          end
        end
      end, { desc = '[T]oggle auto under-cursor [d]iagnostics' })

      -- Keep overrides in `after/lsp/` so they win over nvim-lspconfig on the runtime path. Do
      -- not make blink an LSP dependency: keep it on `InsertEnter` and sync this static
      -- capability table with blink upstream for clients that start earlier.
      vim.lsp.config('*', {
        capabilities = {
          textDocument = {
            completion = {
              completionItem = {
                snippetSupport = true,
                documentationFormat = { 'markdown', 'plaintext' },
                deprecatedSupport = true,
                tagSupport = { valueSet = { 1 } },
                insertReplaceSupport = true,
                resolveSupport = {
                  properties = { 'documentation', 'detail', 'additionalTextEdits', 'command', 'data' },
                },
                insertTextModeSupport = { valueSet = { 1 } },
                labelDetailsSupport = true,
              },
              completionList = {
                itemDefaults = { 'commitCharacters', 'editRange', 'insertTextFormat', 'insertTextMode', 'data' },
              },
              contextSupport = true,
              insertTextMode = 1,
            },
          },
        },
      })

      -- Enable servers explicitly; missing profile binaries need no precheck. Defer activation
      -- off the first-buffer path and cover early ticks where core has not replayed `FileType`.
      vim.schedule(function()
        vim.lsp.enable {
          'basedpyright',
          'lua_ls',
          'jsonls',
          'yamlls',
          'bashls',
          'dockerls',
          'terraformls',
          'helm_ls',
          'ansiblels',
          'jsonnet_ls',
          'docker_compose_language_service',
          'gopls',
          'marksman',
          'nil_ls',
        }
        if vim.v.vim_did_enter == 0 then
          vim.cmd.doautoall 'nvim.lsp.enable FileType'
        end
      end)
    end,
  },
}
