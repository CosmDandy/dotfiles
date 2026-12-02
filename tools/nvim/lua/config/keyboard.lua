local M = {}

local abc = [[a b c d e f g h i j k l m n o p q r s t u v w x y z A B C D E F G H I J K L M N O P Q R S T U V W X Y Z - _ ' ; \ , / . " : | < ? >]]
local graphite =
  'л й м у д г п о ж з т ц с ф ш ь я ы а в щ и к ч р е Л Й М У Д Г П О Ж З Т Ц С Ф Ш Ь Я Ы А В Щ И К Ч Р Е ю Ю н х ё э ъ б Н Х Ё Э Ъ Б'
local langmap = {}
local russian = vim.split(graphite, ' ', { plain = true })
for i, key in ipairs(vim.split(abc, ' ', { plain = true })) do
  langmap[i] = russian[i] .. vim.fn.escape(key, ';,"|\\')
end

function M.setup()
  vim.opt.langmap = table.concat(langmap, ',')
end

return M
