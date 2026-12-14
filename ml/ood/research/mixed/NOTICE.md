# Происхождение и лицензии внешнего корпуса

У каждой записи в `external.jsonl.gz` есть `source_ref`. Тексты отобраны, пробелы и Unicode нормализованы. Оценочные поля Вектора добавлены отдельно. При распространении выборки сохраняйте `source_ref`, этот файл и приложенные лицензии/уведомления. Условия по каждой группе определяются исходным источником.

| Префикс | Атрибуция и условия |
| --- | --- |
| `tatoeba:` | Участники Tatoeba, выгрузка русских предложений от 28.11.2026. [Выгрузки](https://tatoeba.org/en/downloads) · [CC BY 2.0 France](https://creativecommons.org/licenses/by/2.0/fr/). В `tatoeba:ID:имя` сохранены номер предложения и опубликованное имя автора. URL предложения строится как `https://tatoeba.org/en/sentences/ID`. |
| `massive:` | MASSIVE, Amazon.com, Inc. or its affiliates, FitzGerald et al. (2022). Включает тексты SLURP, локализованные на русский. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [уведомление Amazon](licenses/MASSIVE-NOTICE.md) · [публикация](https://arxiv.org/abs/2204.08582). |
| `rubq:` | Ivan Rybin, Vladislav Korablinov, Pavel Efimov, Pavel Braslavski (2021), RuBQ 2.0. [Исходный набор](https://github.com/vladislavneon/RuBQ/tree/fade3eae6a4807c35b19cfce20dfa805fc8c0cdf/RuBQ_2.0) · [CC BY-SA 4.0](licenses/RuBQ-LICENSE.txt). Преобразованные записи этой группы распространяются на тех же условиях. |
| `oasst1:` | Участники OpenAssistant, Köpf et al. (2023), OpenAssistant Conversations. [Исходный набор](https://huggingface.co/datasets/OpenAssistant/oasst1) · [Apache 2.0](licenses/OpenAssistant-LICENSE.txt). |

Точные ревизии и SHA-256 исходных файлов приведены в [sources.json](sources.json). При использовании собранного файла эта таблица применяется и к входящим в него внешним строкам. Для синтетических строк действует документация базового корпуса.
