return {
  {
    'mfussenegger/nvim-lint',
    event = { 'BufReadPre', 'BufNewFile' },
    config = function()
      local lint = require 'lint'
      local warned = {}
      lint.linters_by_ft = {
        lua = { 'luacheck' },
        python = { 'ruff' },
        dockerfile = { 'hadolint' },
        yaml = { 'yamllint' },
        ['yaml.ansible'] = { 'ansible_lint' },
        terraform = { 'tflint' },
      }

      -- NOTE: Run slow mypy checks on save only.
      vim.api.nvim_create_autocmd('BufWritePost', {
        group = vim.api.nvim_create_augroup('lint-mypy', { clear = true }),
        pattern = '*.py',
        callback = function()
          if vim.fn.executable 'mypy' == 1 then
            lint.try_lint 'mypy'
          end
        end,
      })

      -- Run package-wide golangci-lint on save, not through the edit-triggered linter table.
      vim.api.nvim_create_autocmd('BufWritePost', {
        group = vim.api.nvim_create_augroup('lint-golangci', { clear = true }),
        pattern = '*.go',
        callback = function()
          if vim.fn.executable 'golangci-lint' == 1 then
            lint.try_lint 'golangcilint'
          end
        end,
      })

      -- Anchor ansible-lint's relative paths to its cwd before parsing, or findings are
      -- dropped.
      local ansible_parser = lint.linters.ansible_lint.parser
      lint.linters.ansible_lint.parser = function(output, bufnr, linter_cwd)
        output = output:gsub('[^\n]+', function(line)
          if linter_cwd and line:match '^[^/%s][^:]*:%d+' then
            return linter_cwd .. '/' .. line
          end
        end)
        return ansible_parser(output, bufnr, linter_cwd)
      end

      -- Surface tflint's JSON `errors`, not just `issues`. Use the reported location or line 1;
      -- match the module exactly so parent errors do not leak into child modules.
      local tflint_parser = lint.linters.tflint.parser
      lint.linters.tflint.parser = function(output, bufnr, ...)
        local diagnostics = tflint_parser(output, bufnr, ...)
        local ok, decoded = pcall(vim.json.decode, output)
        if not ok or type(decoded) ~= 'table' or type(decoded.errors) ~= 'table' then
          return diagnostics
        end
        local buf_path = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(bufnr), ':.')
        for _, err in ipairs(decoded.errors) do
          local msg = (err.message or ''):gsub('\27%[[%d;]*m', '')
          local dir = msg:match '^Failed to run in ([^;]+);'
          local file, line, col, detail = msg:match '([^%s;:]+%.tf):(%d+),(%d+)[%-%d]*: ([^\n]+)'
          local diag = { lnum = 0, col = 0, severity = vim.diagnostic.severity.ERROR, source = 'tflint', message = msg:match '^[^\n]*' }
          if file == buf_path then
            diag.lnum, diag.col, diag.message = tonumber(line) - 1, tonumber(col) - 1, detail:gsub(':$', '')
            table.insert(diagnostics, diag)
          elseif not dir or vim.fs.dirname(buf_path) == dir then
            table.insert(diagnostics, diag)
          end
        end
        return diagnostics
      end

      local lint_augroup = vim.api.nvim_create_augroup('lint', { clear = true })
      local states = {}

      local function lint_buffer(with_disk)
        if not vim.opt_local.modifiable:get() then
          return
        end
        local ft = vim.bo.filetype
        local ft_linters = lint.linters_by_ft[ft] or lint.linters_by_ft[vim.split(ft, '.', { plain = true })[1]] or {}
        -- Skip yamllint on SOPS ciphertext; length findings are noise.
        if vim.tbl_contains(ft_linters, 'yamllint') and vim.fn.search('^sops:', 'nw') > 0 then
          ft_linters = vim.tbl_filter(function(n)
            return n ~= 'yamllint'
          end, ft_linters)
        end
        local available, missing = {}, {}
        for _, name in ipairs(ft_linters) do
          local linter = lint.linters[name]
          local cmd = (type(linter) == 'table' and linter.cmd) or name
          local reads_disk = type(linter) == 'table' and not linter.stdin
          if vim.fn.executable(cmd) ~= 1 then
            table.insert(missing, name)
          elseif with_disk or not reads_disk then
            table.insert(available, name)
          end
        end
        local new_missing = vim.tbl_filter(function(n)
          return not warned[n]
        end, missing)
        if #new_missing > 0 then
          for _, n in ipairs(new_missing) do
            warned[n] = true
          end
          vim.notify('Linters not installed: ' .. table.concat(new_missing, ', '), vim.log.levels.WARN, { title = 'nvim-lint' })
        end
        -- NOTE: Run from the nearest `ansible.cfg` so role resolution works in nested
        -- projects.
        local rest = {}
        local ansible_root = vim.fs.root(0, 'ansible.cfg')
        for _, name in ipairs(available) do
          if name == 'ansible_lint' and ansible_root then
            lint.try_lint(name, { cwd = ansible_root })
          else
            table.insert(rest, name)
          end
        end
        if #rest > 0 then
          lint.try_lint(rest)
        end
      end

      vim.api.nvim_create_autocmd('BufWipeout', {
        group = lint_augroup,
        callback = function(args)
          local state = states[args.buf]
          if state then
            states[args.buf] = nil
            state.timer:stop()
            state.timer:close()
          end
        end,
      })

      -- Lint on read rather than on every window focus.
      vim.api.nvim_create_autocmd({ 'BufReadPost', 'BufWritePost', 'InsertLeave', 'TextChanged' }, {
        group = lint_augroup,
        callback = function(args)
          local buf = args.buf
          local state = states[buf]
          if not state then
            state = { timer = assert((vim.uv or vim.loop).new_timer()), disk_due = false, generation = 0 }
            states[buf] = state
          end
          -- NOTE: Disk-only linters run on read/write, not stale unsaved edits. Latch the event
          -- across the debounce.
          if args.event == 'BufReadPost' or args.event == 'BufWritePost' then
            state.disk_due = true
          end
          state.generation = state.generation + 1
          local generation = state.generation
          state.timer:stop()
          state.timer:start(
            100,
            0,
            vim.schedule_wrap(function()
              if states[buf] ~= state or state.generation ~= generation then
                return
              end
              local with_disk = state.disk_due
              state.disk_due = false
              if vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_buf_is_loaded(buf) then
                vim.api.nvim_buf_call(buf, function()
                  lint_buffer(with_disk)
                end)
              end
            end)
          )
        end,
      })
    end,
  },
}
