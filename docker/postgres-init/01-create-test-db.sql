-- Runs once, when the container's data volume is first created.
-- Integration tests use their own database so they can truncate tables freely.
CREATE DATABASE rental_test OWNER rental;
