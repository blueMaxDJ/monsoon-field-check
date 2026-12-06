# Monsoon Field Check

A sowing planner for India with place-name search, a map picker, and coordinate entry. It shows recent model-estimated rainfall, ECMWF ensemble forecasts, NISAR radar imagery, and soil-moisture scene availability.

[Open the website](https://bluemaxdj.github.io/monsoon-field-check/)

The site runs directly in the browser. To preview locally, serve this directory with `python3 -m http.server 8000` and open `http://localhost:8000`.

Weather data is provided by [Open-Meteo](https://open-meteo.com/). Place search uses [GeoNames](https://www.geonames.org/) via Open-Meteo, and the map uses [OpenStreetMap](https://www.openstreetmap.org/copyright). NISAR scene metadata and imagery come from [NASA and the Alaska Satellite Facility](https://nisar-docs.asf.alaska.edu/). Soil moisture downloads require NASA Earthdata Login. For sowing advice, consult [IMD Agricultural Meteorology](https://imdagrimet.gov.in/) and check moisture in the field.
