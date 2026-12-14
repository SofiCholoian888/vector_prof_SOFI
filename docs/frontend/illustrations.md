# Маскоты и сюжетные иллюстрации «Вектора»

Снегурочка узнаваема по бирюзовому кокошнику с золотым орнаментом, светлой косе и куртке с цветами. У Лешего листья, ветвистые рога, очки на лбу, зелёная одежда и фиолетовый ролл рюкзака. Компоненты используют `leshii_telescope.webp` с изображением Лешего с подзорной трубой. Дубликат `leshii_telescope_left.png` исключён, соответствующий исходник Снегурочки сохранён в архиве.

## Графика релиза

Генерация изображений в итерации стабилизации составила 0. Из публичного каталога исключены 104 файла общим весом 137,4 МБ. У 31 побайтового дубля сохранён канонический файл. Ещё 73 оригинала перенесены в [архив исходников](../source/design-archive/) с исходными именами и содержимым. Прежние пути встречаются в исторических манифестах. Архив включает прежние баннеры, арт-референсы, примерные экраны и позы для будущих итераций.

В публикации остаются 152 портрета профессий, 15 портретов демопрофилей, 30 иллюстраций ответов, пять инфографик справки и графика используемых экранов. Для каталога система разрешает ID через `lib/profession-images.ts`, для вопросов и демопрофилей — через соответствующие реестры. Портреты и инфографики загружаются в адаптивных размерах через Next Image.

## Сценарии и характерные позы

Таблица включает используемые позы и оригиналы, сохранённые в архиве. Пример экранного применения и размеры используемых WebP указаны ниже.
| Сценарий | Снегурочка | Леший |
|---|---|---|
| Приветствие | `snegurochka_greet_left.png` | `leshii_wave_left.png` |
| Радость | `snegurochka_player_earphones_left.png` | `leshii_jumping_left.png` |
| Любопытство | `snegurochka_curious.webp` | `leshii_telescope.webp` |
| Заинтересованность | `snegurochka_tablet.png` | `leshii_camera.png` |
| Удивление | `snegurochka_surprised.png` | `leshii_surprise.webp` |
| Размышление | `snegurochka_thinking.png` | `leshii_thinking.png` |
| Сосредоточенность | `snegurochka_sit_notebook.png` | `leshii_focus.webp` |
| Вдохновение | `snegurochka_idea_left.png` | `leshii_idea.webp` |
| Исследование | `snegurochka_map.png` | `leshii_compass_left.png` |
| Сомнение | `snegurochka_unsure.webp` | `leshii_doubt.webp` |
| Ожидание | `snegurochka_wait.webp` | `leshii_wait.webp` |
| Поддержка | `snegurochka_support.webp` | `leshii_meditate.png` |
| Ободрение | `snegurochka_hug_book.png` | `leshii_encourage.webp` |
| Лёгкая растерянность | `snegurochka_confused.webp` | `leshii_confused.webp` |
| Поздравление | `snegurochka_celebrate.png` | `leshii_wink_left.png` |
| Достижение цели | `snegurochka_goal.webp` | `leshii_goal.webp` |
| Завершение задания | `snegurochka_checkpoint.webp` | `leshii_checklist.png` |
| Продолжить | `snegurochka_pointing.png` | `leshii_hiking_left.png` |
| Помощь при ошибке | `snegurochka_recover.webp` | `leshii_recover.webp` |
| Нет результатов | `snegurochka_empty.webp` | `leshii_empty.webp` |
| Предложить альтернативу | `snegurochka_alternative.webp` | `leshii_alternative.webp` |

## Используемые WebP

Маскоты используют прозрачный WebP, сюжетные сцены используют непрозрачный WebP. Размеры берутся через `lib/image-sizes.ts`, который строится командой `npm run images:sizes`. Компоненты Next Image задают размеры и `sizes` с учётом видимой области. Общий вес указывается в байтах исходного файла в репозитории. Приёмка каждого файла включает визуальное сравнение и декодирование. Фактическое отображение входит в браузерные проверки соответствующих экранов.

| Файл | Персонаж или тип | Экран | Размер | Байт |
|---|---|---|---:|---:|
| [leshii_alternative.webp](../../public/assets/mascots/leshii/leshii_alternative.webp) | Леший | Подсказка при выборе альтернативы в маршруте | 512 × 512 | 54026 |
| [leshii_doubt.webp](../../public/assets/mascots/leshii/leshii_doubt.webp) | Леший | Пустой поиск пробы | 512 × 512 | 60658 |
| [leshii_empty.webp](../../public/assets/mascots/leshii/leshii_empty.webp) | Леший | Пустая категория возможностей | 512 × 512 | 43916 |
| [leshii_encourage.webp](../../public/assets/mascots/leshii/leshii_encourage.webp) | Леший | Дневник открытий | 512 × 512 | 55952 |
| [leshii_focus.webp](../../public/assets/mascots/leshii/leshii_focus.webp) | Леший | Анкета младшей группы | 512 × 512 | 52774 |
| [leshii_goal.webp](../../public/assets/mascots/leshii/leshii_goal.webp) | Леший | Итог дневника открытий | 512 × 512 | 56652 |
| [leshii_idea.webp](../../public/assets/mascots/leshii/leshii_idea.webp) | Леший | Третье уточнение о задачах | 512 × 512 | 70502 |
| [leshii_surprise.webp](../../public/assets/mascots/leshii/leshii_surprise.webp) | Леший | Результат младшей диагностики | 512 × 512 | 47042 |
| [leshii_telescope.webp](../../public/assets/mascots/leshii/leshii_telescope.webp) | Леший | Главная, выбор входа, четвёртое уточнение, пробы | 512 × 512 | 58910 |
| [leshii_wait.webp](../../public/assets/mascots/leshii/leshii_wait.webp) | Леший | Ожидание AI в очереди | 512 × 512 | 64754 |
| [snegurochka_alternative.webp](../../public/assets/mascots/snegurochka/snegurochka_alternative.webp) | Снегурочка | Выбор альтернативы в шестом уточнении | 512 × 512 | 57206 |
| [snegurochka_checkpoint.webp](../../public/assets/mascots/snegurochka/snegurochka_checkpoint.webp) | Снегурочка | Результат младшей диагностики | 512 × 512 | 55442 |
| [snegurochka_curious.webp](../../public/assets/mascots/snegurochka/snegurochka_curious.webp) | Снегурочка | Первое уточнение об интересах | 512 × 512 | 63484 |
| [snegurochka_goal.webp](../../public/assets/mascots/snegurochka/snegurochka_goal.webp) | Снегурочка | Итог дневника открытий | 512 × 512 | 54710 |
| [snegurochka_recover.webp](../../public/assets/mascots/snegurochka/snegurochka_recover.webp) | Снегурочка | Ошибка или отказ AI | 512 × 512 | 51848 |
| [snegurochka_support.webp](../../public/assets/mascots/snegurochka/snegurochka_support.webp) | Снегурочка | Поддержка в анкете младшей группы | 512 × 512 | 40568 |
| [snegurochka_unsure.webp](../../public/assets/mascots/snegurochka/snegurochka_unsure.webp) | Снегурочка | Пустой поиск образовательной возможности | 512 × 512 | 52902 |
| [snegurochka_wait.webp](../../public/assets/mascots/snegurochka/snegurochka_wait.webp) | Снегурочка | Подготовка запроса AI | 512 × 512 | 45288 |
| [after-school.webp](../../public/assets/vector-stories/after-school.webp) | Сюжетная сцена | Кружки и курсы | 960 × 640 | 171824 |
| [build-your-route.webp](../../public/assets/vector-stories/build-your-route.webp) | Сюжетная сцена | Персональный маршрут | 960 × 640 | 170226 |
| [education-program.webp](../../public/assets/vector-stories/education-program.webp) | Сюжетная сцена | Колледжи, вузы и переход к программам | 960 × 640 | 200022 |
| [investigate-a-profession.webp](../../public/assets/vector-stories/investigate-a-profession.webp) | Сюжетная сцена | Гипотезы и переход к исследованию | 960 × 640 | 155240 |
| [self-guided-project.webp](../../public/assets/vector-stories/self-guided-project.webp) | Сюжетная сцена | Самостоятельное задание | 960 × 640 | 150314 |
| [try-a-profession.webp](../../public/assets/vector-stories/try-a-profession.webp) | Сюжетная сцена | Детали профпробы без отраслевого портрета | 960 × 640 | 144442 |
| [workshop-conversation.webp](../../public/assets/vector-stories/workshop-conversation.webp) | Сюжетная сцена | Пустой диалог примерочной | 960 × 640 | 162208 |
| [leshii_confused.webp](../../public/assets/mascots/leshii/leshii_confused.webp) | Леший | Конфликт версий маршрута | 512 × 512 | 62128 |
| [leshii_recover.webp](../../public/assets/mascots/leshii/leshii_recover.webp) | Леший | Возврат с неизвестного маршрута | 512 × 512 | 56164 |
| [snegurochka_confused.webp](../../public/assets/mascots/snegurochka/snegurochka_confused.webp) | Снегурочка | Ошибка загрузки уточнений | 512 × 512 | 55400 |
| [snegurochka_empty.webp](../../public/assets/mascots/snegurochka/snegurochka_empty.webp) | Снегурочка | Раздел образовательных программ без записей | 512 × 512 | 47478 |

Фотографии профессий берутся по ключу каталога. Сюжетная сцена профпробы сопровождается подписью, когда изображает обобщённый сценарий. Изображения объяснения пути, возрастных групп, 15 демопрофилей, 30 вариантов уточнений и пяти инфографик справки сохраняются в собственных каталогах. На экране младших классов крупные иллюстрации помогают связать вопрос и действие. У старших школьников графика поддерживает содержание кратким контекстом.
