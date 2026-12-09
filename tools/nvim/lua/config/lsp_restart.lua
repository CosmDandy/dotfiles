-- Start a replacement without waiting for the old process to exit; built-in restart stalled on
-- terraform-ls. Shared by the restart mapping and `:TerraformInit`.
return function(clients)
  for _, c in ipairs(clients) do
    local bufs, config = vim.tbl_keys(c.attached_buffers), c.config
    c:stop()
    for _, b in ipairs(bufs) do
      -- NOTE: Resolve the root again: the module may only have gained `.terraform` after init.
      local root = config.root_markers and vim.fs.root(b, config.root_markers) or config.root_dir
      vim.lsp.start(vim.tbl_extend('force', config, { root_dir = root }), {
        bufnr = b,
        reuse_client = function(client, cfg)
          return client.name == cfg.name and client.root_dir == cfg.root_dir and not client:is_stopped()
        end,
      })
    end
  end
end
