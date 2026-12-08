# Сверка веток перед редизайном — 03.12.2026

Базовый main: `30a4352550f101821e6cce41c2852d7ee333c503`. Все пять push workflows для этого коммита завершились успешно.

| Ветка | Проверенный HEAD | Решение |
|---|---|---|
| content/an05-self-guided-trials-v16 | cb83ec3d369fc6ee072f88e87dd2bdabfa555d52 | В истории main; пакет AN-05.16 сохранён как кандидат, PR #22 merged. |
| content/an06-profession-images | bc7969d04587f1f297275839b417bfa2cb98815b | В истории main; 152 PNG и привязка по ID, PR #28 merged. |
| data/an05-self-guided-trials | 75399b823d373aa6063dbe626d81e2d93f7184bf | Исходный Excel сохранён в docs/source/an05/archive/; PR #20 устарел. |
| data/navigator-freeze-1 | 08c8245c6a158f9f8337ae8de703227041ad2af0 | Шесть основных файлов побайтно совпадают с main; руководство ai_integration обновлено; PR #13. |
| docs/api-route-inventory-2026-11-28 | 2abcbbcd834a3e02ffae1198e754b79c0c145638 | PR #17 merged; актуальные маршруты и проверочный скрипт сохранены, документация дополнена поздними контрактами. |
| feature/be-01-02-login-codes-smtp | 5f44881053353af6082388f50e2c0d59ccf0ff42 | PR #16 merged; login/code, verify, миграция 014, SMTP и тесты сохранены, P0 усиление в PR #30. |
| feature/be-04-05-account-delete-catalog | c684fdd7e436f2dfe7a5f25daff937e2d07186e7 | PR #19 merged; тесты удаления и целостности каталога сохранены. |
| feature/be-07-08-bvb-import | 8878bcc6a8bbef93bd0f5f86bfebdb969434a25e | В истории main, PR #24 merged через #30. |
| feature/be-12-13-pdf-report-email | 6b4049d247ec6eb323d9f665d257d56f699d770a | В истории main, PR #27 merged через #30. |
| feature/be-15-independent-trials | e37442fbb30242e55418f7f18ce7b530240c2a84 | PR #21 merged; маршруты и тесты самостоятельных проб сохранены, активный freeze содержит 42 задания. |
| feature/hybrid-auth | 038326f2725a3b36a8f22f85a1fae28d37ff858d | Шесть файлов Data Freeze совпадают; старые версии промптов 1.0.11/1.0.2/1.0.2 не заменяют 1.0.12/1.0.6/1.0.6. Старый список структуры сохранён рядом. PR #14 устарел. |

PR #12: все шесть файлов app/account присутствуют, четыре совпадают побайтно, AuthForms и AccountCabinet имеют более поздние изменения.
PR #10: primary-experience.css совпадает с #11 и main; #11 merged, page.tsx и globals.css получили последующие изменения, иллюстрации уточнений остаются подключены.
 
Этот документ фиксирует сверку, а не утверждает удаление веток. Развёртывание и изменение БД не выполнялись.
