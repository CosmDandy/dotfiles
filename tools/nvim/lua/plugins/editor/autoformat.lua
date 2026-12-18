-- Python save-format is opt-in: Ruff's user config can rewrite imports in projects with no
-- config. Use `:FormatOnSaveToggle [ft]` for this session.
local off_on_save = { python = true }

return {
  'stevearc/conform.nvim',
  event = { 'BufWritePre' },
  cmd = { 'ConformInfo' },
  init = function()
    vim.api.nvim_create_user_command('FormatOnSaveToggle', function(args)
      local ft = args.args ~= '' and args.args or vim.bo.filetype
      off_on_save[ft] = not off_on_save[ft] or nil
      vim.notify(('Format on save for %s: %s'):format(ft, off_on_save[ft] and 'OFF' or 'ON'), vim.log.levels.INFO)
    end, { nargs = '?', complete = 'filetype', desc = 'Toggle format on save for a filetype' })
  end,
  keys = require('config.keyboard').keys {
    {
      '<leader>f',
      function()
        require('conform').format {
          async = true,
          timeout_ms = 3000,
        }
      end,
      mode = '',
      desc = '[F]ormat buffer',
    },
    {
      '<leader>tf',
      function()
        vim.g.conform_format_on_save = not (vim.g.conform_format_on_save ~= false)
        local state = vim.g.conform_format_on_save and 'ON' or 'OFF'
        vim.notify('Format on save: ' .. state, vim.log.levels.INFO)
      end,
      mode = '',
      desc = 'Toggle [F]ormat on save',
    },
  },
  opts = {
    notify_no_formatters = false,

    -- Set fallback in defaults, not format calls, so per-filetype `lsp_format = 'never'` wins.
    default_format_opts = {
      lsp_format = 'fallback',
    },

    format_on_save = function(bufnr)
      if vim.g.conform_format_on_save == false then
        return false
      end

      local bufname = vim.api.nvim_buf_get_name(bufnr)
      local filetype = vim.bo[bufnr].filetype

      local disable_filetypes = { 'sql', 'text', 'markdown' }
      if vim.tbl_contains(disable_filetypes, filetype) or off_on_save[filetype] then
        return false
      end

      -- Do not rewrite vendored files or assets shipped verbatim by roles.
      if bufname:match '/roles/.*/files/' or bufname:match '/vendor/' then
        return false
      end

      local max_filesize = 100 * 1024
      local ok, stats = pcall(vim.uv.fs_stat, bufname)
      if ok and stats and stats.size > max_filesize then
        return false
      end

      return {
        timeout_ms = 3000,
      }
    end,

    formatters_by_ft = {
      python = { 'ruff_fix', 'ruff_format' },

      lua = { 'stylua' },

      -- Run goimports before gofumpt so imports are fixed without undoing stricter formatting;
      -- gopls uses the same style.
      go = { 'goimports', 'gofumpt' },

      -- NOTE: An empty formatter list still permits LSP fallback. Return `never` for skips,
      -- including YAML templates yamlfmt cannot parse.
      yaml = function(bufnr)
        local skip = { lsp_format = 'never' }
        local name = vim.api.nvim_buf_get_name(bufnr)
        if vim.bo[bufnr].filetype == 'helm' or name:match '/templates/' then
          return skip
        end
        -- Skip GitLab CI YAML: yamlfmt joins wrapped script scalars.
        if name:match '%.gitlab%-ci%.ya?ml$' or name:match '/%.gitlab/ci/' or name:match '/ci%-cd/' or name:match '/gitlab%-templates/' then
          return skip
        end
        -- NOTE: Never run formatters on encrypted YAML: rewriting vault payloads can break
        -- decryption, and SOPS metadata belongs to SOPS.
        local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
        if (lines[1] or ''):match '^%$ANSIBLE_VAULT' then
          return skip
        end
        for _, line in ipairs(lines) do
          if line:match '^sops:' then
            return skip
          end
          -- Leave unquoted Jinja to diagnostics; yamlfmt rewrites it as a flow map.
          if line:find('{', 1, true) and (line:match '^%s*%-?%s*[%w_.-]+:%s*{%s*{' or line:match '^%s*%- {%s*{') then
            return skip
          end
          -- Preserve upstream CRD formatting.
          if line:match '^kind:%s*CustomResourceDefinition' then
            return skip
          end
        end
        return { 'yamlfmt' }
      end,

      bash = { 'shfmt' },
      zsh = { 'shfmt' },
      sh = { 'shfmt' },

      -- NOTE: Leave plain HCL unformatted; Terraform formatting damaged Nomad jobs (see
      -- terraformls.lua).
      hcl = {},
      terraform = { 'terraform_fmt' },
      ['terraform-vars'] = { 'terraform_fmt' },

      dockerfile = {}, -- LSP formatting only

      jsonnet = { 'jsonnetfmt' },
    },

    formatters = {
      -- NOTE: Keep stock Ruff args so project config takes precedence over the user fallback.

      -- Keep folded-scalar line breaks to avoid long task messages; two spaces before inline
      -- comments match yamllint.
      yamlfmt = {
        prepend_args = {
          '-formatter',
          'indent=2,include_document_start=true,retain_line_breaks_single=true,pad_line_comments=2,drop_merge_tag=true,scan_folded_as_literal=true',
        },
      },

      -- NOTE: Do not pass `-i`: absent EditorConfig, Conform sets it from buffer shiftwidth
      -- when expanding tabs.
      shfmt = {
        prepend_args = {
          '-bn', -- binary operators at the start of a line
          '-ci', -- indent case branches
          '-sr', -- redirections after the command
        },
      },
    },
  },
}
