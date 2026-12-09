return {
  -- NOTE: Exclude plain HCL: Terraform formatting rewrites Nomad interpolation and fails on
  -- templated names.
  filetypes = { 'terraform', 'terraform-vars' },
  -- Export direnv from the LSP root for provider-schema access. Unlike `direnv exec`, a blocked
  -- `.envrc` leaves the server running with Neovim's environment.
  cmd = function(dispatchers, config)
    local env, unset = nil, {}
    if config.root_dir and vim.fn.executable 'direnv' == 1 then
      -- NOTE: Cap the synchronous direnv call at 5 s; an uncached `.envrc` can block the UI.
      local out = vim.system({ 'direnv', 'export', 'json' }, { cwd = config.root_dir, text = true }):wait(5000)
      local ok, vars = pcall(vim.json.decode, out.code == 0 and out.stdout ~= '' and out.stdout or 'null')
      if ok and type(vars) == 'table' then
        env = {}
        for k, v in pairs(vars) do
          if type(v) == 'string' then
            env[k] = v
          else
            -- Translate direnv's nulls to `env -u` so stale inherited variables are removed.
            vim.list_extend(unset, { '-u', k })
          end
        end
      end
    end
    -- Suppress server tracing; stderr otherwise fills Neovim's LSP error log.
    local cmd = { 'terraform-ls', 'serve', '-log-file=/dev/null' }
    if #unset > 0 then
      cmd = vim.list_extend(vim.list_extend({ 'env' }, unset), cmd)
    end
    return vim.lsp.rpc.start(cmd, dispatchers, { cwd = config.root_dir, env = env })
  end,
  -- NOTE: Terraform-ls reads validate-on-save from initialization options, not workspace
  -- settings.
  init_options = {
    experimentalFeatures = {
      validateOnSave = true,
    },
    -- Skip project-local Ansible collections during Terraform indexing.
    indexing = {
      ignoreDirectoryNames = { '.ansible' },
    },
  },

  -- Fetch providers without the backend for completion, then restart to load schemas. Shared
  -- `LspAttach` handles code lenses.
  on_attach = function(_, bufnr)
    vim.api.nvim_buf_create_user_command(bufnr, 'TerraformInit', function()
      local dir = vim.fs.dirname(vim.api.nvim_buf_get_name(bufnr))
      vim.notify('terraform init -backend=false in ' .. dir, vim.log.levels.INFO)
      -- NOTE: Allow lockfile updates: readonly init can omit this platform's `h1:` checksum, so
      -- provider schema loading fails.
      local cmd = { 'terraform', 'init', '-backend=false', '-input=false', '-no-color' }
      vim.system(cmd, { cwd = dir, text = true }, function(out)
        vim.schedule(function()
          if out.code == 0 then
            -- NOTE: Restart explicitly: Neovim 0.12 on Linux does not advertise dynamic file
            -- watching for `.terraform` changes.
            require 'config.lsp_restart'(vim.lsp.get_clients { name = 'terraformls' })
            vim.notify('terraform init: providers in place, terraform-ls restarted', vim.log.levels.INFO)
          else
            vim.notify('terraform init failed:\n' .. (out.stderr or ''), vim.log.levels.ERROR)
          end
        end)
      end)
    end, { desc = 'Fetch providers for completion (no backend)' })
  end,
}
