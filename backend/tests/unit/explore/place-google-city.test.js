import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import mapper from "../../../src/modules/explore/mappers/explore.mapper.js";

const yaml = createRequire(import.meta.url)("js-yaml");
const row = {
  id: "place-id",
  name: "Attraction",
  provider_id: "attraction-google-id",
  city_id: "city-uuid",
  city_name: "Delhi",
  city_official_name: "Delhi",
  google_city_place_id: "parent-google-id",
  latitude: 28.6,
  longitude: 77.2,
  rating: 4.5,
  review_count: 12,
  distance_km: 1.234,
};
test("place mapping exposes parent Google ID without replacing existing fields or mutating source", () => {
  const original = structuredClone(row),
    result = mapper.toPlace(row);
  expect(result.city).toEqual({
    id: "city-uuid",
    name: "Delhi",
    officialName: "Delhi",
    googleCityPlaceId: "parent-google-id",
  });
  const withoutGoogle = mapper.toPlace({
    ...row,
    google_city_place_id: undefined,
  });
  expect(result).toEqual({
    ...withoutGoogle,
    city: { ...withoutGoogle.city, googleCityPlaceId: "parent-google-id" },
  });
  expect(result.distanceKm).toBe(1.23);
  expect(result.id).toBe(row.id);
  expect(row).toEqual(original);
});
test.each([null, undefined])(
  "unavailable parent Google ID is an explicit null, never an attraction/UUID fallback: %s",
  (value) => {
    expect(
      mapper.toPlace({ ...row, google_city_place_id: value }).city,
    ).toEqual({
      id: "city-uuid",
      name: "Delhi",
      officialName: "Delhi",
      googleCityPlaceId: null,
    });
  },
);
test.each(["today-apis.yaml", "today-apis.bundle.yaml"])(
  "Swagger documents additive nullable parent-city ID: %s",
  (file) => {
    const doc = yaml.load(
      readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8"),
    );
    const city = doc.components.schemas.ExplorePlace.properties.city;
    expect(city.required).toContain("googleCityPlaceId");
    expect(city.properties.googleCityPlaceId).toMatchObject({
      type: "string",
      nullable: true,
    });
    expect(city.properties.id).toMatchObject({
      type: "string",
      format: "uuid",
    });
    expect(doc.paths["/explore/places"].get.responses["200"]).toBeDefined();
  },
);
