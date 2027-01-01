<?php

declare(strict_types=1);

namespace App\Models;

class User
{
    public const STATUS_ACTIVE = 'active';

    private string $name;
    private string $email;

    public function __construct(string $name, string $email)
    {
        $this->name = $name;
        $this->email = $email;
    }

    public function getName(): string
    {
        return $this->name;
    }

    public function getEmail(): string
    {
        return $this->email;
    }

    public function save(): bool
    {
        return true;
    }

    public static function find(int $id): ?self
    {
        return null;
    }
}
