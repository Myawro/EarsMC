# EarsMC

[![CI](https://github.com/Myawro/EarsMC/actions/workflows/ci.yml/badge.svg)](https://github.com/Myawro/EarsMC/actions/workflows/ci.yml)

[English](README.md) | **Русский**

Браузерное расширение, которое дорисовывает возможности мода
[Ears](https://ears.y2k.diy/) в интерактивных 3D-просмотрщиках скинов на
[NameMC](https://namemc.com), [Crafty.gg](https://crafty.gg) и
[Laby.net](https://laby.net).

Эти сайты показывают скин как обычную модель игрока, поэтому уши, хвост,
крылья и остальные части Ears на них не видны. EarsMC читает данные Ears прямо
из файла скина и добавляет недостающую геометрию в сцену самого сайта, так что
управление камерой, анимация, плащи и интерфейс остаются родными.

![Просмотрщик NameMC без EarsMC и с ним](store/screenshots/02-namemc.png)

Авторы: DocPaint и Avro170.

## Установка

<a href="https://addons.mozilla.org/en-US/firefox/addon/earsmc/"><img src="store/badges/firefox.svg" alt="Установить дополнение для Firefox" height="60"></a>
<a href="https://chromewebstore.google.com/detail/earsmc/jgnaidafajijmlnaihjdflidccpfbcpe"><img src="store/badges/chrome-web-store.png" alt="Доступно в Chrome Web Store" height="60"></a>

## Что умеет

- Данные Ears v0 (цветные пиксели) и v1 (битовая упаковка), Alfalfa
- Уши всех режимов и привязок, хвост (включая cross/star), морда, рог, нимбы,
  когти, грудь, крылья, плащ Ears
- Ears 2: пальцеходящие ноги, обмен спинки куртки и хвоста
- Стираемые области, светящиеся (emissive) пиксели
- Анимация хвоста и крыльев в такт анимации ходьбы на сайте
- Кнопка Ears рядом с родными кнопками просмотрщика; выбор запоминается

Плащи сайта не трогаются. Плащ Ears заменяет родной только если он есть в
скине и Ears включён; в режиме элитр он скрыт.

## Совместимость

[NameMC Extras](https://github.com/NameMC-Extras/NameMC-Extras) на странице
профиля заменяет просмотрщик NameMC своим. EarsMC в него не встраивается:
детали Ears там не рисуются, кнопка Ears скрыта, сами расширения друг другу не
мешают. Там, где Extras оставляет родной просмотрщик (например, на страницах
скинов), EarsMC работает как обычно.

## Сборка

Нужен Node.js 22.18 или новее.

```sh
npm install
npm run build      # dist/firefox и dist/chrome
npm test           # модульные тесты ядра
npm run typecheck
npm run package    # сборка и zip-архивы в dist/
```

## Релизы

Готовые архивы лежат на
[странице релизов](https://github.com/Myawro/EarsMC/releases): для Firefox,
для Chrome и архив с исходниками. Архив для Firefox не подписан Mozilla,
поэтому обычный Firefox принимает его только как временное дополнение (см.
ниже).

Номер версии хранится в `package.json`; сборка переносит его в манифест.
Чтобы выпустить новую версию:

1. Описать изменения в новом разделе [CHANGELOG.md](CHANGELOG.md).
2. Поднять версию: `npm version patch --no-git-tag-version` (или `minor`,
   `major`).
3. Закоммитить и отправить в `main`.

CI собирает расширение при каждой отправке. Если в `package.json` стоит
версия, для которой релиза ещё нет, CI сам создаёт тег `v<версия>` и релиз на
GitHub с тремя архивами и соответствующим разделом списка изменений. Отправки
без смены версии дают только артефакты сборки на странице запуска.

## Установка для разработки

Firefox, Zen и другие производные: открыть `about:debugging`, раздел
«This Firefox», нажать «Load Temporary Add-on…» и выбрать
`dist/firefox/manifest.json`. Временное дополнение живёт до перезапуска
браузера; после пересборки нажать Reload там же.

Chrome: `chrome://extensions`, включить режим разработчика, «Load unpacked»,
выбрать папку `dist/chrome`.

## Структура

- `src/core` - разбор PNG и формата Ears, построение геометрии; не зависит от
  браузера и конкретного сайта
- `src/sites/shared` - общая привязка геометрии к three.js
- `src/sites/<сайт>` - адаптеры под каждый сайт
- `scripts` - сборка расширения и генерация иконок
- `store` - тексты, скриншоты, промо-картинки и кнопки для магазинов
  расширений
- `test` - модульные тесты ядра

## Лицензия

Apache-2.0, см. [LICENSE](LICENSE). Логика формата и геометрии перенесена из
мода Ears (MIT), подробности в [THIRD_PARTY.md](THIRD_PARTY.md).

Проект не связан с авторами Ears, NameMC, Crafty.gg, LabyMod, Mojang и
Microsoft.
