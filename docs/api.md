# Predvideni API klici

Povzetek prvotnih poti iz [idejne zasnove](Bookify.pdf). Razširjeni seznam operacij in pravila za nalogo 2 so v [načrtu mikrostoritev](nacrt-mikrostoritev.md).

## User Service

- `POST /users/register`
- `POST /users/login`
- `GET /users/{id}`
- `PUT /users/{id}`

## Catalog Service

- `GET /services`
- `GET /services/{id}`
- `POST /services`
- `PUT /services/{id}`
- `DELETE /services/{id}`

## Notification Service

- `GET /notifications?userId={id}`
- `POST /notifications`
- `PATCH /notifications/{id}/read`

## Provider Service

- `GET /providers`
- `GET /providers/{id}`
- `POST /providers`
- `PUT /providers/{id}`

## Availability Service

- `GET /slots?providerId={id}`
- `POST /slots`
- `POST /slots/{id}/reserve`
- `POST /slots/{id}/release`

## Booking Service

- `POST /bookings`
- `GET /bookings/{id}`
- `GET /bookings?userId={id}`
- `PATCH /bookings/{id}/cancel`

## Logging Service

- `POST /logs`
- `GET /logs/{datumOd}/{datumDo}`
- `DELETE /logs`
